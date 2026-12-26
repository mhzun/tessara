using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MeshEngine.Signaling;

/// <summary>
/// JSON signaling over WebSocket. The same protocol is spoken by the Cloudflare Worker
/// (/signal/{roomId}) and by the self-hosted backend (/ws/room/{code}), so the client can
/// switch between them without changing a line of protocol code.
/// </summary>
public sealed class SignalingClient : IAsyncDisposable
{
    private readonly ClientWebSocket _socket = new();
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private CancellationTokenSource? _cts;
    private Task? _loop;

    public string Url { get; }
    public string Kind { get; }
    public bool IsOpen => _socket.State == WebSocketState.Open;

    public event Action<JsonObject>? OnMessage;
    public event Action<string>? OnClosed;

    public SignalingClient(string url, string kind)
    {
        Url = url;
        Kind = kind;
    }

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

    public async Task SendAsync(object message, CancellationToken ct)
    {
        if (_socket.State != WebSocketState.Open) return;
        var bytes = JsonSerializer.SerializeToUtf8Bytes(message);
        await _sendLock.WaitAsync(ct);
        try
        {
            await _socket.SendAsync(bytes, WebSocketMessageType.Text, true, ct);
        }
        catch (WebSocketException)
        {
            // the receive loop reports the close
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

                if (JsonNode.Parse(ms.ToArray()) is JsonObject json) OnMessage?.Invoke(json);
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
