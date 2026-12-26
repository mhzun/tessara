using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using MeshEngine.Crypto;
using MeshEngine.Framing;

namespace MeshEngine.Transport;

public enum PathKind
{
    None = 0,
    P2P = 1,
    RelayCf = 2,
    RelaySelf = 3,
    RelayTurn = 4,
}

public static class PathNames
{
    public static string Display(PathKind kind) => kind switch
    {
        PathKind.P2P => "P2P",
        PathKind.RelayCf => "Relay(CF)",
        PathKind.RelaySelf => "Relay(Self)",
        PathKind.RelayTurn => "Relay(TURN)",
        _ => "None",
    };
}

/// <summary>RFC 5389 STUN binding request/response (XOR-MAPPED-ADDRESS only).</summary>
public static class StunClient
{
    internal static readonly byte[] Magic = { 0x21, 0x12, 0xA4, 0x42 };

    public static byte[] BuildBindingRequest(out byte[] transactionId)
    {
        transactionId = RandomNumberGenerator.GetBytes(12);
        var request = new byte[20];
        request[0] = 0x00;
        request[1] = 0x01;   // Binding Request
        request[2] = 0x00;
        request[3] = 0x00;   // no attributes
        Magic.CopyTo(request, 4);
        transactionId.CopyTo(request, 8);
        return request;
    }

    public static bool TryParseBindingResponse(byte[] data, byte[] transactionId, out IPEndPoint? mapped)
    {
        mapped = null;
        if (data.Length < 20) return false;
        if (data[0] != 0x01 || data[1] != 0x01) return false;           // Binding Success Response
        if (!data.AsSpan(4, 4).SequenceEqual(Magic)) return false;
        if (!data.AsSpan(8, 12).SequenceEqual(transactionId)) return false;

        var position = 20;
        while (position + 4 <= data.Length)
        {
            var type = (data[position] << 8) | data[position + 1];
            var length = (data[position + 2] << 8) | data[position + 3];
            var valueStart = position + 4;
            if (valueStart + length > data.Length) break;

            if (type == 0x0020 && length >= 8)                          // XOR-MAPPED-ADDRESS
            {
                mapped = ParseXorAddress(data.AsSpan(valueStart, length));
                if (mapped is not null) return true;
            }

            position = valueStart + ((length + 3) & ~3);
        }

        return false;
    }

    /// <summary>Decodes an XOR-MAPPED / XOR-RELAYED / XOR-PEER address attribute value (IPv4).</summary>
    public static IPEndPoint? ParseXorAddress(ReadOnlySpan<byte> value)
    {
        // value: [0] reserved, [1] family, [2..3] port ^ 0x2112, [4..7] address ^ magic
        if (value.Length < 8 || value[1] != 0x01) return null;
        var port = ((value[2] << 8) | value[3]) ^ 0x2112;
        var ip = new byte[4];
        for (var i = 0; i < 4; i++) ip[i] = (byte)(value[4 + i] ^ Magic[i]);
        return new IPEndPoint(new IPAddress(ip), port);
    }

    public static byte[] BuildXorAddress(IPEndPoint endpoint)
    {
        var address = endpoint.Address.GetAddressBytes();
        if (address.Length != 4) throw new ArgumentException("only IPv4 addresses are supported", nameof(endpoint));

        var value = new byte[8];
        value[1] = 0x01;
        var port = (ushort)(endpoint.Port ^ 0x2112);
        value[2] = (byte)(port >> 8);
        value[3] = (byte)port;
        for (var i = 0; i < 4; i++) value[4 + i] = (byte)(address[i] ^ Magic[i]);
        return value;
    }
}

/// <summary>Raw UDP socket used for hole punching and the direct media path.</summary>
public sealed class UdpPath : IAsyncDisposable
{
    private readonly UdpClient _udp;
    private CancellationTokenSource? _cts;
    private Task? _loop;

    public IPEndPoint Local => (IPEndPoint)_udp.Client.LocalEndPoint!;
    public event Action<byte[], IPEndPoint>? OnDatagram;

    /// <summary>收到的数据报总数与最近一个来源（验收与排障用）。</summary>
    private int _received;
    public int ReceivedCount => Volatile.Read(ref _received);
    public IPEndPoint? LastFrom { get; private set; }

    public UdpPath(int port = 0)
    {
        _udp = new UdpClient(new IPEndPoint(IPAddress.Any, port));
    }

    public void Start()
    {
        _cts = new CancellationTokenSource();
        _loop = Task.Run(() => LoopAsync(_cts.Token), CancellationToken.None);
    }

    /// <summary>
    /// STUN discovery against several servers at once. Must run before <see cref="Start"/> so the
    /// receive loop does not steal the binding responses.
    /// </summary>
    public async Task<List<IPEndPoint>> DiscoverAllAsync(IEnumerable<IPEndPoint> servers, CancellationToken ct, int timeoutMs = 2000)
    {
        var pending = new List<byte[]>();
        foreach (var server in servers)
        {
            var request = StunClient.BuildBindingRequest(out var transactionId);
            try
            {
                await _udp.SendAsync(request, server, ct);
                pending.Add(transactionId);
            }
            catch (SocketException)
            {
                // the local firewall may refuse the datagram; discovery simply continues
            }
        }

        var found = new List<IPEndPoint>();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(timeoutMs);
        try
        {
            while (pending.Count > 0 && !timeout.IsCancellationRequested)
            {
                var result = await _udp.ReceiveAsync(timeout.Token);
                for (var i = pending.Count - 1; i >= 0; i--)
                {
                    if (StunClient.TryParseBindingResponse(result.Buffer, pending[i], out var mapped) && mapped is not null)
                    {
                        found.Add(mapped);
                        pending.RemoveAt(i);
                    }
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (SocketException) { }
        catch (ObjectDisposedException) { }

        return found;
    }

    private async Task LoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var result = await _udp.ReceiveAsync(ct);
                Interlocked.Increment(ref _received);
                LastFrom = result.RemoteEndPoint;
                OnDatagram?.Invoke(result.Buffer, result.RemoteEndPoint);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (SocketException)
            {
                try { await Task.Delay(50, ct); } catch (OperationCanceledException) { break; }
            }
            catch (ObjectDisposedException)
            {
                break;
            }
        }
    }

    public async Task SendAsync(byte[] data, IPEndPoint destination, CancellationToken ct)
    {
        try
        {
            await _udp.SendAsync(data, destination, ct);
        }
        catch (SocketException)
        {
            // ICMP unreachable during punching is expected
        }
    }

    public async ValueTask DisposeAsync()
    {
        _cts?.Cancel();
        _udp.Dispose();
        if (_loop is not null)
        {
            try { await _loop; } catch (Exception) { }
        }
    }
}

/// <summary>WebSocket relay path (Cloudflare Worker or self-hosted backend).</summary>
public sealed class RelayPath : IAsyncDisposable
{
    private readonly ClientWebSocket _socket = new();
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private CancellationTokenSource? _cts;
    private Task? _loop;

    public string Url { get; }
    public bool IsOpen => _socket.State == WebSocketState.Open;
    public event Action<byte[]>? OnBinary;
    public event Action<string>? OnText;
    public event Action<string>? OnClosed;

    public RelayPath(string url) => Url = url;

    public async Task<bool> TryConnectAsync(CancellationToken ct, int timeoutSeconds = 10)
    {
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(timeoutSeconds));
            await _socket.ConnectAsync(new Uri(Url), timeout.Token);
            _cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            _loop = Task.Run(() => ReceiveLoopAsync(_cts.Token), CancellationToken.None);
            return true;
        }
        catch (Exception)
        {
            return false;
        }
    }

    public async Task SendAsync(byte[] frame, CancellationToken ct)
    {
        if (_socket.State != WebSocketState.Open) throw new InvalidOperationException("relay socket closed");
        await _sendLock.WaitAsync(ct);
        try
        {
            await _socket.SendAsync(frame, WebSocketMessageType.Binary, true, ct);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    private async Task ReceiveLoopAsync(CancellationToken ct)
    {
        var buffer = new byte[64 * 1024];
        try
        {
            while (!ct.IsCancellationRequested && _socket.State == WebSocketState.Open)
            {
                using var ms = new MemoryStream();
                WebSocketReceiveResult result;
                do
                {
                    result = await _socket.ReceiveAsync(new ArraySegment<byte>(buffer), ct);
                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        OnClosed?.Invoke("closed");
                        return;
                    }

                    ms.Write(buffer, 0, result.Count);
                } while (!result.EndOfMessage);

                if (result.MessageType == WebSocketMessageType.Binary)
                {
                    OnBinary?.Invoke(ms.ToArray());
                }
                else if (result.MessageType == WebSocketMessageType.Text)
                {
                    // the Durable Object announces joined / peer-joined / peer-left as text
                    OnText?.Invoke(Encoding.UTF8.GetString(ms.ToArray()));
                }
            }
        }
        catch (OperationCanceledException)
        {
            // normal shutdown
        }
        catch (Exception ex)
        {
            OnClosed?.Invoke(ex.Message);
        }
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            _cts?.Cancel();
            if (_socket.State == WebSocketState.Open)
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await _socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", timeout.Token);
            }
        }
        catch (Exception)
        {
            // best effort
        }
        finally
        {
            _socket.Dispose();
            _sendLock.Dispose();
            if (_loop is not null)
            {
                try { await _loop; } catch (Exception) { }
            }
        }
    }
}

/// <summary>
/// Unified link over the active path. Every payload is sealed with the end-to-end key before it
/// touches the transport, so the relay only ever sees ciphertext. The first authenticated
/// datagram received on UDP promotes the link to P2P.
/// </summary>
public sealed class MeshLink : IAsyncDisposable
{
    private readonly MeshCrypto _crypto;
    private readonly object _gate = new();
    private UdpPath? _udp;
    private RelayPath? _relay;
    private TurnClient? _turn;
    private IPEndPoint? _udpRemote;
    private IPEndPoint? _turnRemote;
    private PathKind _path = PathKind.None;
    private ulong _counter;
    private int _undecryptable;

    /// <summary>收到但解不开的数据报数（对端密钥不一致或帧被截断时会出现）。</summary>
    public int UndecryptableCount => Volatile.Read(ref _undecryptable);

    public PathKind Path
    {
        get { lock (_gate) return _path; }
    }

    public string? PathDetail { get; private set; }
    public IPEndPoint? UdpRemote { get { lock (_gate) return _udpRemote; } }
    public IPEndPoint? TurnRemote { get { lock (_gate) return _turnRemote; } }

    public event Action<PathKind>? OnPathChanged;
    public event Action<FrameKind, byte[]>? OnFrame;

    public MeshLink(MeshCrypto crypto) => _crypto = crypto;

    public void AttachUdp(UdpPath udp)
    {
        _udp = udp;
        udp.OnDatagram += HandleUdp;
    }

    public void AttachRelay(RelayPath relay)
    {
        _relay = relay;
        relay.OnBinary += HandleRelay;
    }

    public void AttachTurn(TurnClient turn)
    {
        _turn = turn;
        turn.OnDatagram += HandleTurn;
    }

    public void UseRelay(PathKind kind, string detail)
    {
        lock (_gate)
        {
            _path = kind;
            PathDetail = detail;
        }

        OnPathChanged?.Invoke(kind);
    }

    private void HandleUdp(byte[] data, IPEndPoint from)
    {
        if (!_crypto.TryOpen(data, out _, out var payload) || payload.Length < 1)
        {
            Interlocked.Increment(ref _undecryptable);
            return;
        }

        PathKind? promoted = null;
        lock (_gate)
        {
            if (_turn is not null && _turn.Server.Equals(from))
            {
                // The peer reached our reflexive candidate through its own TURN allocation. The
                // answers must go back through our allocation, never to the TURN server's address.
                if (_path != PathKind.P2P && _turnRemote is not null && _path != PathKind.RelayTurn)
                {
                    _path = PathKind.RelayTurn;
                    PathDetail = $"turn://{_turn.Server}->{_turnRemote}";
                    promoted = PathKind.RelayTurn;
                }
            }
            else
            {
                _udpRemote = from;
                if (_path != PathKind.P2P)
                {
                    _path = PathKind.P2P;
                    PathDetail = $"udp://{from}";
                    promoted = PathKind.P2P;
                }
            }
        }

        if (promoted is not null) OnPathChanged?.Invoke(promoted.Value);
        OnFrame?.Invoke((FrameKind)payload[0], payload[1..]);
    }

    private void HandleTurn(byte[] data, IPEndPoint from)
    {
        if (!_crypto.TryOpen(data, out _, out var payload) || payload.Length < 1) return;

        var promoted = false;
        lock (_gate)
        {
            _turnRemote = from;
            if (_path != PathKind.P2P && _path != PathKind.RelayTurn)
            {
                _path = PathKind.RelayTurn;
                PathDetail = $"turn://{_turn?.Server}->{from}";
                promoted = true;
            }
        }

        if (promoted) OnPathChanged?.Invoke(PathKind.RelayTurn);
        OnFrame?.Invoke((FrameKind)payload[0], payload[1..]);
    }

    private void HandleRelay(byte[] frame)
    {
        if (!RelayFrame.TryUnwrap(frame, out _, out var sealedPayload)) return;
        if (!_crypto.TryOpen(sealedPayload, out _, out var payload) || payload.Length < 1) return;
        OnFrame?.Invoke((FrameKind)payload[0], payload[1..]);
    }

    private ulong NextCounter() => Interlocked.Increment(ref _counter);

    public async Task SendAsync(FrameKind kind, byte[] body, CancellationToken ct)
    {
        var payload = new byte[1 + body.Length];
        payload[0] = (byte)kind;
        Buffer.BlockCopy(body, 0, payload, 1, body.Length);
        var sealedFrame = _crypto.Seal(NextCounter(), payload);

        switch (Path)
        {
            case PathKind.P2P:
                if (_udp is null || _udpRemote is null) throw new InvalidOperationException("p2p path is not ready");
                await _udp.SendAsync(sealedFrame, _udpRemote, ct);
                break;
            case PathKind.RelayTurn:
                if (_turn is null || _turnRemote is null) throw new InvalidOperationException("turn path is not ready");
                await _turn.SendToAsync(sealedFrame, _turnRemote, ct);
                break;
            case PathKind.RelayCf:
            case PathKind.RelaySelf:
                if (_relay is null) throw new InvalidOperationException("relay path is not ready");
                await _relay.SendAsync(RelayFrame.Wrap(kind, sealedFrame), ct);
                break;
            default:
                throw new InvalidOperationException("no active path");
        }
    }

    /// <summary>Sends a sealed control frame straight at a candidate (hole punching).</summary>
    public async Task PunchAsync(byte[] body, IPEndPoint candidate, CancellationToken ct)
    {
        if (_udp is null) return;
        var payload = new byte[1 + body.Length];
        payload[0] = (byte)FrameKind.Ctrl;
        Buffer.BlockCopy(body, 0, payload, 1, body.Length);
        await _udp.SendAsync(_crypto.Seal(NextCounter(), payload), candidate, ct);
    }

    /// <summary>
    /// Sends a sealed control frame through our TURN allocation. The permission for the peer's
    /// address is created on first use; <paramref name="target"/> becomes the TURN remote when the
    /// frame is the first one that leaves the allocation.
    /// </summary>
    public async Task PunchViaTurnAsync(byte[] body, IPEndPoint target, CancellationToken ct)
    {
        if (_turn is null) return;
        if (!await _turn.EnsurePermissionAsync(target.Address, ct)) return;

        lock (_gate) _turnRemote ??= target;

        var payload = new byte[1 + body.Length];
        payload[0] = (byte)FrameKind.Ctrl;
        Buffer.BlockCopy(body, 0, payload, 1, body.Length);
        await _turn.SendToAsync(_crypto.Seal(NextCounter(), payload), target, ct);
    }

    public async ValueTask DisposeAsync()
    {
        if (_udp is not null) await _udp.DisposeAsync();
        if (_relay is not null) await _relay.DisposeAsync();
        _crypto.Dispose();
    }
}
