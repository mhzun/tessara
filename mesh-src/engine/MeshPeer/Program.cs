using System.Net;
using System.Text.Json;
using MeshEngine;
using MeshEngine.Audio;
using MeshEngine.Transport;
using MeshEngine.Voice;
#if WINDOWS
using MeshEngine.Windows;
#endif

var argv = ParseArgs(args);

if (argv.ContainsKey("help") || !argv.ContainsKey("room"))
{
    Console.WriteLine("""
        mesh-peer — headless acceptance peer (signaling + voice frames + tunnel)

          --room XXXX-XXXX-XXXX-XXXX   room code (required)
          --role host|guest            role (default host)
          --name <name>                display name shown to a browser peer (default mesh-peer)
          --api http://127.0.0.1:8080  backend base url
          --relay <wss://worker>     worker base url (optional; omit to use the backend only)
          --frames 20                  audio frames to send
          --interval 20                ms between frames (synthetic capture only)
          --duration 8                 seconds to keep receiving after sending
          --tunnel-listen ip:port      local TCP listener that tunnels to the peer
          --tunnel-target ip:port      local service the peer should reach
          --tunnel-open-target ip:port address the peer should dial for each forwarded stream
                                       (loopback only; default: the peer's own --tunnel-target)
          --no-tunnel                  start with the tunnel closed (the peer can open it by ctrl)
          --turn turn:host:port        TURN server (default: backend /v1/config)
          --turn-user / --turn-pass    TURN long-term credentials
          --turn-seconds 5             how long to punch through TURN before the WS relay
          --audio sine|pulse|wasapi|apm|dfn
                                       capture/playback profile (default sine)
          --audio-python <exe>         python for the apm/dfn helpers (default: python)
          --audio-tools <dir>          directory holding apm_duplex.py / dfn_duplex.py
          --force-relay                skip UDP hole punching and TURN
          --force-turn                 skip UDP hole punching, try TURN first
          --ctrl <json>                sealed control frame to send once the link is up
          --punch-seconds 4            hole punching window
          --handshake-seconds 25       wait for the peer key
          --report /tmp/peer.json      where to write the json report
          --peer-id <id>               override the local peer id
        """);
    return argv.ContainsKey("room") ? 0 : 2;
}

var room = argv["room"];
var role = argv.GetValueOrDefault("role", "host");
var frames = int.Parse(argv.GetValueOrDefault("frames", "20"));
var interval = int.Parse(argv.GetValueOrDefault("interval", "20"));
var duration = int.Parse(argv.GetValueOrDefault("duration", "8"));
var sendDelay = int.Parse(argv.GetValueOrDefault("send-delay", "300"));
var reportPath = argv.GetValueOrDefault("report", "/tmp/mesh-peer-report.json");
var totalTimeout = int.Parse(argv.GetValueOrDefault("timeout", "90"));
var audioMode = argv.GetValueOrDefault("audio", "sine");
var ctrl = argv.GetValueOrDefault("ctrl");

var options = new MeshOptions
{
    RoomCode = room,
    Role = role,
    Name = argv.GetValueOrDefault("name", "mesh-peer"),
    PeerId = argv.GetValueOrDefault("peer-id", Guid.NewGuid().ToString("N")[..12]),
    ApiBase = argv.GetValueOrDefault("api", "http://127.0.0.1:8080"),
    RelayBase = argv.GetValueOrDefault("relay", ""),
    ForceRelay = argv.ContainsKey("force-relay"),
    ForceTurn = argv.ContainsKey("force-turn"),
    PunchSeconds = int.Parse(argv.GetValueOrDefault("punch-seconds", "4")),
    HandshakeSeconds = int.Parse(argv.GetValueOrDefault("handshake-seconds", "25")),
    TurnSeconds = int.Parse(argv.GetValueOrDefault("turn-seconds", "5")),
    TurnUrl = argv.GetValueOrDefault("turn"),
    TurnUsername = argv.GetValueOrDefault("turn-user"),
    TurnPassword = argv.GetValueOrDefault("turn-pass"),
    TunnelListen = ParseEndpoint(argv.GetValueOrDefault("tunnel-listen")),
    TunnelTarget = ParseEndpoint(argv.GetValueOrDefault("tunnel-target")),
    TunnelOpenTarget = argv.GetValueOrDefault("tunnel-open-target"),
};

var (capture, renderer) = CreateAudio(audioMode, argv);
var realtimeCapture = audioMode != "sine";
if (realtimeCapture) interval = 0;   // a real device paces itself; an extra delay would halve the frame rate

var startedAt = DateTimeOffset.UtcNow;
var stopwatch = System.Diagnostics.Stopwatch.StartNew();
var errors = new List<string>();
var exitCode = 0;
MeshNode? node = null;
VoiceStats? stats = null;
string path = "None";
string? pathDetail = null;

using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(totalTimeout));

try
{
    node = new MeshNode(options);
    Console.WriteLine($"[mesh-peer] role={role} room={node.RoomCode} public={node.PublicRoomId} peer={node.PeerId}");

    await node.StartAsync(cts.Token);
    if (argv.ContainsKey("no-tunnel")) await node.SetTunnelAsync(false);
    path = PathNames.Display(node.Path);
    pathDetail = node.PathDetail;
    Console.WriteLine($"[mesh-peer] signaling={node.SignalingKind} {node.SignalingUrl}");
    Console.WriteLine($"[mesh-peer] path={path} detail={pathDetail}");

    var codec = new OpusCodec(48000, 2, 20, 32000);
    var voice = node.CreateVoice(codec, capture, renderer);
    var drain = Task.Run(() => voice.DrainAsync(cts.Token), CancellationToken.None);

    if (sendDelay > 0) await Task.Delay(sendDelay, cts.Token);
    if (ctrl is not null)
    {
        await node.SendCtrlAsync(ctrl, cts.Token);
        Console.WriteLine($"[mesh-peer] ctrl sent: {ctrl}");
    }

    await voice.SendFramesAsync(frames, interval, cts.Token);
    Console.WriteLine($"[mesh-peer] sent {voice.Stats.Sent} audio frames");

    var deadline = DateTime.UtcNow.AddSeconds(duration);
    while (DateTime.UtcNow < deadline && !cts.IsCancellationRequested)
    {
        await Task.Delay(100, cts.Token);
    }

    stats = voice.Stats;
    path = PathNames.Display(node.Path);
    pathDetail = node.PathDetail;
    Console.WriteLine($"[mesh-peer] received={stats.Received} decoded={stats.Decoded} lost={stats.Lost} jitter={stats.JitterMs:F2}ms");
    await cts.CancelAsync();
    try { await drain; } catch (Exception) { }
}
catch (Exception ex)
{
    errors.Add(ex.Message);
    Console.Error.WriteLine($"[mesh-peer] FAILED: {ex}");
    exitCode = 1;
}
finally
{
    if (node is not null)
    {
        foreach (var error in node.Errors) errors.Add(error);
        try { await node.DisposeAsync(); } catch (Exception ex) { errors.Add($"dispose: {ex.Message}"); }
    }

    var report = new
    {
        role,
        room = node?.RoomCode ?? room,
        publicRoomId = node?.PublicRoomId,
        peerId = node?.PeerId,
        remotePeerId = node?.RemotePeerId,
        path,
        pathDetail,
        signaling = new { kind = node?.SignalingKind ?? "none", url = node?.SignalingUrl ?? "" },
        audio = stats is null
            ? null
            : new
            {
                sent = stats.Sent,
                received = stats.Received,
                decoded = stats.Decoded,
                lost = stats.Lost,
                jitterMs = Math.Round(stats.JitterMs, 3),
                targetMs = Math.Round(stats.TargetMs, 3),
            },
        tunnel = new
        {
            enabled = node?.TunnelEnabled ?? false,
            listen = node?.TunnelListener?.Endpoint.ToString(),
            target = node?.TunnelTarget?.Target.ToString(),
            listenConnections = node?.TunnelListener?.Connections ?? 0,
            listenBytesOut = node?.TunnelListener?.BytesOut ?? 0,
            listenBytesIn = node?.TunnelListener?.BytesIn ?? 0,
            targetConnections = node?.TunnelTarget?.Connections ?? 0,
            targetBytesIn = node?.TunnelTarget?.BytesIn ?? 0,
            targetBytesOut = node?.TunnelTarget?.BytesOut ?? 0,
        },
        audioProfile = new { mode = audioMode, capture = capture.Name, renderer = renderer.Name },
        turn = new { relayed = node?.RelayedEndpoint?.ToString() },
        udp = new
        {
            received = node?.UdpReceived ?? 0,
            undecryptable = node?.UdpUndecryptable ?? 0,
            lastFrom = node?.UdpLastFrom?.ToString(),
        },
        crypto = node?.CryptoSuite ?? "ECDH-P256+HKDF-SHA256+AES-256-GCM",
        candidates = new
        {
            local = node?.LocalCandidates.Select(c => c.ToString()).ToArray() ?? [],
            peer = node?.PeerCandidates.Select(c => c.ToString()).ToArray() ?? [],
        },
        startedAt,
        endedAt = DateTimeOffset.UtcNow,
        elapsedMs = stopwatch.ElapsedMilliseconds,
        errors,
    };

    var json = JsonSerializer.Serialize(report, new JsonSerializerOptions { WriteIndented = true });
    try
    {
        await File.WriteAllTextAsync(reportPath, json);
        Console.WriteLine($"[mesh-peer] report -> {reportPath}");
    }
    catch (Exception ex)
    {
        Console.Error.WriteLine($"[mesh-peer] cannot write report: {ex.Message}");
        Console.WriteLine(json);
    }
}

return exitCode;

static Dictionary<string, string> ParseArgs(string[] argv)
{
    var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    for (var i = 0; i < argv.Length; i++)
    {
        var key = argv[i];
        if (!key.StartsWith("--", StringComparison.Ordinal)) continue;
        var value = i + 1 < argv.Length && !argv[i + 1].StartsWith("--", StringComparison.Ordinal)
            ? argv[++i]
            : "true";
        map[key[2..]] = value;
    }

    return map;
}

static IPEndPoint? ParseEndpoint(string? value)
{
    if (string.IsNullOrWhiteSpace(value)) return null;
    var parts = value.Split(':');
    if (parts.Length != 2) throw new ArgumentException($"bad endpoint: {value}");
    return new IPEndPoint(IPAddress.Parse(parts[0]), int.Parse(parts[1]));
}

static (IAudioCapturer Capture, IAudioRenderer Renderer) CreateAudio(string mode, Dictionary<string, string> argv)
{
    switch (mode.ToLowerInvariant())
    {
        case "sine":
            return (new SineWaveCapture(48000, 2), new NullRenderer());
        case "pulse":
            return (new PulseAudioCapture(48000, 2), new PulseAudioRenderer(48000, 2));
#if WINDOWS
        case "wasapi":
        case "apm":
        case "dfn":
            return WindowsAudio.Create(
                mode,
                argv.GetValueOrDefault("audio-python"),
                argv.GetValueOrDefault("audio-tools"));
#endif
        default:
            throw new ArgumentException($"unknown --audio mode: {mode}");
    }
}
