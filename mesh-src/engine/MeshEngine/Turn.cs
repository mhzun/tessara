using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

namespace MeshEngine.Transport;

/// <summary>
/// Minimal TURN client (RFC 5766) over UDP: Allocate with long-term credentials, CreatePermission
/// and Send/Data indications. Channels are not bound — at 50 audio frames per second the extra
/// attribute bytes of an indication are irrelevant, and indications keep the code small.
///
/// Both peers are expected to have TURN configured: the path is established between the two
/// relayed addresses, which is the only variant that does not depend on NAT behaviour.
/// </summary>
public sealed class TurnClient : IAsyncDisposable
{
    private const int HeaderSize = 20;

    private const ushort AllocateRequest = 0x0003;
    private const ushort RefreshRequest = 0x0004;
    private const ushort CreatePermissionRequest = 0x0008;
    private const ushort SendIndication = 0x0016;
    private const ushort DataIndication = 0x0017;
    private const ushort SuccessClass = 0x0100;

    private const ushort AttrUsername = 0x0006;
    private const ushort AttrMessageIntegrity = 0x0008;
    private const ushort AttrErrorCode = 0x0009;
    private const ushort AttrLifetime = 0x000D;
    private const ushort AttrRealm = 0x0014;
    private const ushort AttrNonce = 0x0015;
    private const ushort AttrXorRelayedAddress = 0x0016;
    private const ushort AttrRequestedTransport = 0x0019;
    private const ushort AttrXorPeerAddress = 0x0012;
    private const ushort AttrData = 0x0013;

    private readonly UdpClient _udp;
    private readonly IPEndPoint _server;
    private readonly string _username;
    private readonly string _password;
    private readonly ConcurrentDictionary<string, TaskCompletionSource<byte[]>> _pending = new();
    private readonly HashSet<IPAddress> _permitted = new();
    private readonly object _gate = new();
    private CancellationTokenSource? _cts;
    private Task? _loop;
    private Task? _keepalive;
    private byte[] _key = Array.Empty<byte>();
    private string _realm = "";
    private string _nonce = "";

    public IPEndPoint Server => _server;
    public IPEndPoint? Relayed { get; private set; }

    /// <summary>Payload of an incoming Data indication, with the peer endpoint it came from.</summary>
    public event Action<byte[], IPEndPoint>? OnDatagram;
    public event Action<string>? OnError;

    public TurnClient(IPEndPoint server, string username, string password)
    {
        _server = server;
        _username = username;
        _password = password;
        _udp = new UdpClient(new IPEndPoint(IPAddress.Any, 0));
        _udp.Connect(server);
    }

    /// <summary>Parses "turn:host:port" (UDP only). Returns null for anything else.</summary>
    public static IPEndPoint? ParseUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return null;
        var text = url.Trim();
        if (text.StartsWith("turn:", StringComparison.OrdinalIgnoreCase)) text = text[5..];
        else if (text.StartsWith("turns:", StringComparison.OrdinalIgnoreCase)) return null; // TLS/TCP is out of scope
        else return null;

        var query = text.IndexOf('?');
        if (query >= 0) text = text[..query];

        var colon = text.LastIndexOf(':');
        if (colon <= 0 || !int.TryParse(text[(colon + 1)..], out var port)) return null;
        if (!IPAddress.TryParse(text[..colon], out var address)) return null;
        return new IPEndPoint(address, port);
    }

    public async Task<bool> TryAllocateAsync(CancellationToken ct)
    {
        _cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        _loop = Task.Run(() => LoopAsync(_cts.Token), CancellationToken.None);

        var requested = (AttrRequestedTransport, new byte[] { 0x11, 0x00, 0x00, 0x00 });   // UDP
        var anonymous = await RequestAsync(AllocateRequest, [requested], authenticate: false, ct);
        if (anonymous is null) return false;

        if (!IsSuccess(anonymous.Value.Type))
        {
            // 401 with REALM + NONCE is the expected answer of a long-term-credential server.
            if (!ReadChallenge(anonymous.Value.Attributes)) return false;
        }

        var authenticated = await RequestAsync(AllocateRequest, [requested], authenticate: true, ct);
        if (authenticated is null || !IsSuccess(authenticated.Value.Type)) return false;

        foreach (var (type, value) in authenticated.Value.Attributes)
        {
            if (type != AttrXorRelayedAddress) continue;
            Relayed = StunClient.ParseXorAddress(value);
            break;
        }

        if (Relayed is null) return false;
        _keepalive = Task.Run(() => KeepaliveLoopAsync(_cts.Token), CancellationToken.None);
        return true;
    }

    public async Task<bool> EnsurePermissionAsync(IPAddress address, CancellationToken ct)
    {
        lock (_gate)
        {
            if (_permitted.Contains(address)) return true;
        }

        var response = await RequestAsync(
            CreatePermissionRequest,
            [(AttrXorPeerAddress, StunClient.BuildXorAddress(new IPEndPoint(address, 0)))],
            authenticate: true,
            ct);
        if (response is null || !IsSuccess(response.Value.Type)) return false;

        lock (_gate) _permitted.Add(address);
        return true;
    }

    /// <summary>Message class bits: 0b01 is success, 0b11 is error — testing one bit is not enough.</summary>
    private static bool IsSuccess(ushort type) => (type & 0x0110) == SuccessClass;

    public async Task SendToAsync(byte[] payload, IPEndPoint peer, CancellationToken ct)
    {
        var body = new List<byte>();
        AppendAttribute(body, AttrXorPeerAddress, StunClient.BuildXorAddress(peer));
        AppendAttribute(body, AttrData, payload);
        var message = new byte[HeaderSize + body.Count];
        WriteHeader(message, SendIndication, body.Count, RandomNumberGenerator.GetBytes(12));
        body.CopyTo(message, HeaderSize);
        try
        {
            await _udp.SendAsync(message, ct);
        }
        catch (SocketException)
        {
            // the allocation may have expired; the keepalive loop reports it
        }
    }

    private async Task<(ushort Type, List<(ushort Type, byte[] Value)> Attributes)?> RequestAsync(
        ushort requestType,
        (ushort Type, byte[] Value)[] attributes,
        bool authenticate,
        CancellationToken ct)
    {
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var transactionId = RandomNumberGenerator.GetBytes(12);
            var request = BuildRequest(requestType, transactionId, attributes, authenticate);
            var response = await TransactAsync(request, transactionId, ct);
            if (response is null) return null;

            var parsed = ParseAttributes(response);
            var error = ReadErrorCode(parsed);
            if (error == 438 && ReadChallenge(parsed)) continue;   // stale nonce: retry with the fresh one
            return ((ushort)((response[0] << 8) | response[1]), parsed);
        }

        return null;
    }

    private byte[] BuildRequest(ushort type, byte[] transactionId, (ushort Type, byte[] Value)[] attributes, bool authenticate)
    {
        var body = new List<byte>();
        foreach (var (attributeType, value) in attributes) AppendAttribute(body, attributeType, value);
        if (!authenticate)
        {
            var plain = new byte[HeaderSize + body.Count];
            WriteHeader(plain, type, body.Count, transactionId);
            body.CopyTo(plain, HeaderSize);
            return plain;
        }

        AppendAttribute(body, AttrUsername, Encoding.UTF8.GetBytes(_username));
        AppendAttribute(body, AttrRealm, Encoding.UTF8.GetBytes(_realm));
        AppendAttribute(body, AttrNonce, Encoding.UTF8.GetBytes(_nonce));

        // MESSAGE-INTEGRITY is computed over the message with the length field already covering
        // the integrity attribute itself (RFC 5389 §15.4).
        var signed = new byte[HeaderSize + body.Count];
        WriteHeader(signed, type, body.Count + 24, transactionId);
        body.CopyTo(signed, HeaderSize);
        using var hmac = new HMACSHA1(_key);
        AppendAttribute(body, AttrMessageIntegrity, hmac.ComputeHash(signed));

        var message = new byte[HeaderSize + body.Count];
        WriteHeader(message, type, body.Count, transactionId);
        body.CopyTo(message, HeaderSize);
        return message;
    }

    private async Task<byte[]?> TransactAsync(byte[] request, byte[] transactionId, CancellationToken ct, int timeoutMs = 2500)
    {
        var key = Convert.ToHexString(transactionId);
        var completion = new TaskCompletionSource<byte[]>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[key] = completion;
        try
        {
            await _udp.SendAsync(request, ct);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(timeoutMs);
            return await completion.Task.WaitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            return null;
        }
        catch (SocketException)
        {
            return null;
        }
        finally
        {
            _pending.TryRemove(key, out _);
        }
    }

    private async Task LoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            UdpReceiveResult result;
            try
            {
                result = await _udp.ReceiveAsync(ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (SocketException)
            {
                try { await Task.Delay(50, ct); } catch (OperationCanceledException) { break; }
                continue;
            }
            catch (ObjectDisposedException)
            {
                break;
            }

            var data = result.Buffer;
            if (data.Length < HeaderSize) continue;
            if ((data[0] & 0xC0) == 0x40) continue;                               // ChannelData: we never bind channels
            if (!data.AsSpan(4, 4).SequenceEqual(StunClient.Magic)) continue;

            var type = (ushort)((data[0] << 8) | data[1]);
            if (type == DataIndication)
            {
                IPEndPoint? peer = null;
                byte[]? payload = null;
                foreach (var (attributeType, value) in ParseAttributes(data))
                {
                    if (attributeType == AttrXorPeerAddress) peer = StunClient.ParseXorAddress(value);
                    else if (attributeType == AttrData) payload = value;
                }

                if (peer is not null && payload is not null) OnDatagram?.Invoke(payload, peer);
                continue;
            }

            if (_pending.TryGetValue(Convert.ToHexString(data.AsSpan(8, 12)), out var completion))
            {
                completion.TrySetResult(data);
            }
        }
    }

    private async Task KeepaliveLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(200), ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }

            try
            {
                await RequestAsync(RefreshRequest, [(AttrLifetime, new byte[] { 0x00, 0x00, 0x02, 0x58 })], true, ct);

                IPAddress[] peers;
                lock (_gate) peers = _permitted.ToArray();
                foreach (var peer in peers)
                {
                    lock (_gate) _permitted.Remove(peer);
                    await EnsurePermissionAsync(peer, ct);
                }
            }
            catch (Exception ex)
            {
                OnError?.Invoke(ex.Message);
            }
        }
    }

    private bool ReadChallenge(List<(ushort Type, byte[] Value)> attributes)
    {
        string? realm = null;
        string? nonce = null;
        foreach (var (type, value) in attributes)
        {
            if (type == AttrRealm) realm = Encoding.UTF8.GetString(value);
            else if (type == AttrNonce) nonce = Encoding.UTF8.GetString(value);
        }

        if (realm is null || nonce is null) return false;
        _realm = realm;
        _nonce = nonce;
        _key = MD5.HashData(Encoding.UTF8.GetBytes($"{_username}:{_realm}:{_password}"));
        return true;
    }

    private static int ReadErrorCode(List<(ushort Type, byte[] Value)> attributes)
    {
        foreach (var (type, value) in attributes)
        {
            if (type != AttrErrorCode || value.Length < 4) continue;
            return (value[2] & 0x07) * 100 + value[3];
        }

        return 0;
    }

    private static List<(ushort Type, byte[] Value)> ParseAttributes(ReadOnlySpan<byte> message)
    {
        var attributes = new List<(ushort, byte[])>();
        var position = HeaderSize;
        while (position + 4 <= message.Length)
        {
            var type = (ushort)((message[position] << 8) | message[position + 1]);
            var length = (message[position + 2] << 8) | message[position + 3];
            var start = position + 4;
            if (start + length > message.Length) break;
            attributes.Add((type, message.Slice(start, length).ToArray()));
            position = start + ((length + 3) & ~3);
        }

        return attributes;
    }

    private static void AppendAttribute(List<byte> body, ushort type, byte[] value)
    {
        body.Add((byte)(type >> 8));
        body.Add((byte)type);
        body.Add((byte)(value.Length >> 8));
        body.Add((byte)value.Length);
        body.AddRange(value);
        while ((body.Count & 3) != 0) body.Add(0);
    }

    private static void WriteHeader(byte[] message, ushort type, int length, byte[] transactionId)
    {
        message[0] = (byte)(type >> 8);
        message[1] = (byte)type;
        message[2] = (byte)(length >> 8);
        message[3] = (byte)length;
        StunClient.Magic.CopyTo(message, 4);
        transactionId.CopyTo(message, 8);
    }

    public async ValueTask DisposeAsync()
    {
        try { _cts?.Cancel(); } catch (ObjectDisposedException) { }
        _udp.Dispose();
        foreach (var task in new[] { _loop, _keepalive })
        {
            if (task is null) continue;
            try { await task; } catch (Exception) { }
        }
    }
}
