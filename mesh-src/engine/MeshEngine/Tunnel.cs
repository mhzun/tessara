using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using MeshEngine.Framing;
using MeshEngine.Transport;

namespace MeshEngine.Tunnel;

/// <summary>
/// Local TCP listener that tunnels every accepted connection to the peer.
/// Minimal viable case: TCP 127.0.0.1:9090 (this side) -> peer's 127.0.0.1:8080.
/// </summary>
public sealed class TunnelForwarder : IAsyncDisposable
{
    private readonly MeshLink _link;
    private readonly TcpListener _listener;
    private readonly ConcurrentDictionary<uint, TcpClient> _streams = new();
    private readonly uint _streamBit;
    private readonly byte[] _openPayload;
    private uint _nextId;
    private long _connections;
    private long _bytesOut;
    private long _bytesIn;
    private bool _running;

    public IPEndPoint Endpoint { get; }
    public long Connections => Interlocked.Read(ref _connections);
    public long BytesOut => Interlocked.Read(ref _bytesOut);
    public long BytesIn => Interlocked.Read(ref _bytesIn);

    /// <param name="streamBit">
    /// Marks the stream ids this forwarder allocates, so a node that both exposes a local
    /// service and consumes a remote one can tell its own streams from the peer's.
    /// </param>
    /// <param name="openTarget">
    /// "host:port" the peer should connect each stream to. Empty (the default) keeps the peer's
    /// configured target, which is what older peers expect.
    /// </param>
    public TunnelForwarder(MeshLink link, IPEndPoint endpoint, uint streamBit = 0, string? openTarget = null)
    {
        _link = link;
        Endpoint = endpoint;
        _streamBit = streamBit;
        _openPayload = string.IsNullOrWhiteSpace(openTarget) ? Array.Empty<byte>() : System.Text.Encoding.UTF8.GetBytes(openTarget);
        _listener = new TcpListener(endpoint);
    }

    public void Start()
    {
        _listener.Start();
        _running = true;
        _ = Task.Run(AcceptLoopAsync);
    }

    private async Task AcceptLoopAsync()
    {
        while (_running)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync();
            }
            catch (Exception)
            {
                break;
            }

            var id = (uint)(Interlocked.Increment(ref _nextId) & 0x7FFFFFFF) | _streamBit;
            _streams[id] = client;
            Interlocked.Increment(ref _connections);
            await _link.SendAsync(FrameKind.Tunnel, TunnelFrame.Pack(id, TunnelOp.Open, _openPayload), CancellationToken.None);
            _ = Task.Run(() => PumpClientAsync(id, client));
        }
    }

    private async Task PumpClientAsync(uint id, TcpClient client)
    {
        var buffer = new byte[TunnelFrame.MaxChunk];
        var stream = client.GetStream();
        try
        {
            while (client.Connected)
            {
                var read = await stream.ReadAsync(buffer);
                if (read <= 0) break;
                Interlocked.Add(ref _bytesOut, read);
                await _link.SendAsync(FrameKind.Tunnel, TunnelFrame.Pack(id, TunnelOp.Data, buffer.AsSpan(0, read)), CancellationToken.None);
            }
        }
        catch (Exception)
        {
            // socket closed
        }
        finally
        {
            _streams.TryRemove(id, out _);
            try { client.Close(); } catch (Exception) { }
            try
            {
                await _link.SendAsync(FrameKind.Tunnel, TunnelFrame.Pack(id, TunnelOp.Close, Array.Empty<byte>()), CancellationToken.None);
            }
            catch (Exception) { }
        }
    }

    public async Task OnFrameAsync(byte[] body)
    {
        if (!TunnelFrame.TryUnpack(body, out var id, out var op, out var data)) return;

        switch (op)
        {
            case TunnelOp.Close:
                if (_streams.TryRemove(id, out var closing))
                {
                    try { closing.Close(); } catch (Exception) { }
                }

                break;
            case TunnelOp.Data:
                if (_streams.TryGetValue(id, out var client))
                {
                    try
                    {
                        await client.GetStream().WriteAsync(data);
                        Interlocked.Add(ref _bytesIn, data.Length);
                    }
                    catch (Exception) { }
                }

                break;
        }
    }

    public ValueTask DisposeAsync()
    {
        _running = false;
        try { _listener.Stop(); } catch (Exception) { }
        foreach (var client in _streams.Values)
        {
            try { client.Close(); } catch (Exception) { }
        }

        _streams.Clear();
        return ValueTask.CompletedTask;
    }
}

/// <summary>
/// Peer side of the tunnel: connects each incoming stream to the local service.
/// Data frames that arrive while the local connection is still being established are queued,
/// so the first request bytes are never lost to the connect race.
/// </summary>
public sealed class TunnelTarget : IAsyncDisposable
{
    private readonly MeshLink _link;
    private readonly IPEndPoint _target;
    private readonly ConcurrentDictionary<uint, StreamState> _streams = new();
    private long _connections;
    private long _bytesIn;
    private long _bytesOut;

    private sealed class StreamState
    {
        public readonly SemaphoreSlim Gate = new(1, 1);
        public readonly Queue<byte[]> Pending = new();
        public required IPEndPoint Endpoint { get; init; }
        public TcpClient? Client;
    }

    public IPEndPoint Target => _target;
    public long Connections => Interlocked.Read(ref _connections);
    public long BytesIn => Interlocked.Read(ref _bytesIn);
    public long BytesOut => Interlocked.Read(ref _bytesOut);

    public TunnelTarget(MeshLink link, IPEndPoint target)
    {
        _link = link;
        _target = target;
    }

    /// <summary>
    /// An Open frame may carry the address the peer wants this stream to reach ("host:port"), which is
    /// how one peer exposes several ports at once. Only loopback is accepted: a peer must not be able
    /// to make this machine dial arbitrary addresses on its network. An empty payload keeps the
    /// configured target, an invalid one closes the stream.
    /// </summary>
    private static bool TryParseTarget(ReadOnlySpan<byte> data, out IPEndPoint? endpoint)
    {
        endpoint = null;
        if (data.IsEmpty) return true;

        var text = System.Text.Encoding.UTF8.GetString(data);
        var separator = text.LastIndexOf(':');
        if (separator <= 0 || !int.TryParse(text[(separator + 1)..], out var port) || port is < 1 or > 65535) return false;

        var host = text[..separator].Trim('[', ']');
        IPAddress address;
        if (string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase)) address = IPAddress.Loopback;
        else if (!IPAddress.TryParse(host, out address!) || !IPAddress.IsLoopback(address)) return false;

        endpoint = new IPEndPoint(address, port);
        return true;
    }

    public async Task OnFrameAsync(byte[] body)
    {
        if (!TunnelFrame.TryUnpack(body, out var id, out var op, out var data)) return;

        switch (op)
        {
            case TunnelOp.Open:
            {
                if (!TryParseTarget(data, out var requested))
                {
                    try
                    {
                        await _link.SendAsync(FrameKind.Tunnel, TunnelFrame.Pack(id, TunnelOp.Close, Array.Empty<byte>()), CancellationToken.None);
                    }
                    catch (Exception) { }

                    return;
                }

                var state = new StreamState { Endpoint = requested ?? _target };
                _streams[id] = state;
                _ = Task.Run(() => ConnectAsync(id, state));
                break;
            }
            case TunnelOp.Data:
            {
                if (!_streams.TryGetValue(id, out var state)) break;
                await state.Gate.WaitAsync();
                try
                {
                    if (state.Client is null)
                    {
                        state.Pending.Enqueue(data);
                        break;
                    }

                    await state.Client.GetStream().WriteAsync(data);
                    Interlocked.Add(ref _bytesOut, data.Length);
                }
                catch (Exception) { }
                finally
                {
                    state.Gate.Release();
                }

                break;
            }
            case TunnelOp.Close:
                if (_streams.TryRemove(id, out var closing))
                {
                    await closing.Gate.WaitAsync();
                    try { closing.Client?.Close(); } catch (Exception) { }
                    finally { closing.Gate.Release(); }
                }

                break;
        }
    }

    private async Task ConnectAsync(uint id, StreamState state)
    {
        var client = new TcpClient();
        try
        {
            await client.ConnectAsync(state.Endpoint.Address, state.Endpoint.Port);
        }
        catch (Exception)
        {
            _streams.TryRemove(id, out _);
            try
            {
                await _link.SendAsync(FrameKind.Tunnel, TunnelFrame.Pack(id, TunnelOp.Close, Array.Empty<byte>()), CancellationToken.None);
            }
            catch (Exception) { }

            return;
        }

        await state.Gate.WaitAsync();
        try
        {
            state.Client = client;
            Interlocked.Increment(ref _connections);
            while (state.Pending.Count > 0)
            {
                var chunk = state.Pending.Dequeue();
                await client.GetStream().WriteAsync(chunk);
                Interlocked.Add(ref _bytesOut, chunk.Length);
            }
        }
        catch (Exception) { }
        finally
        {
            state.Gate.Release();
        }

        try
        {
            await _link.SendAsync(FrameKind.Tunnel, TunnelFrame.Pack(id, TunnelOp.OpenAck, Array.Empty<byte>()), CancellationToken.None);
        }
        catch (Exception) { }

        _ = Task.Run(() => PumpAsync(id, client));
    }

    private async Task PumpAsync(uint id, TcpClient client)
    {
        var buffer = new byte[TunnelFrame.MaxChunk];
        var stream = client.GetStream();
        try
        {
            while (client.Connected)
            {
                var read = await stream.ReadAsync(buffer);
                if (read <= 0) break;
                Interlocked.Add(ref _bytesIn, read);
                await _link.SendAsync(FrameKind.Tunnel, TunnelFrame.Pack(id, TunnelOp.Data, buffer.AsSpan(0, read)), CancellationToken.None);
            }
        }
        catch (Exception)
        {
            // socket closed
        }
        finally
        {
            _streams.TryRemove(id, out _);
            try { client.Close(); } catch (Exception) { }
            try
            {
                await _link.SendAsync(FrameKind.Tunnel, TunnelFrame.Pack(id, TunnelOp.Close, Array.Empty<byte>()), CancellationToken.None);
            }
            catch (Exception) { }
        }
    }

    public ValueTask DisposeAsync()
    {
        foreach (var state in _streams.Values)
        {
            try { state.Client?.Close(); } catch (Exception) { }
        }

        _streams.Clear();
        return ValueTask.CompletedTask;
    }
}
