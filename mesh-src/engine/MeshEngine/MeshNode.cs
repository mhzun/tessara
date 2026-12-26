using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MeshEngine.Audio;
using MeshEngine.Crypto;
using MeshEngine.Framing;
using MeshEngine.Signaling;
using MeshEngine.Transport;
using MeshEngine.Tunnel;
using MeshEngine.Voice;

namespace MeshEngine;

public sealed class MeshOptions
{
    public required string RoomCode { get; init; }
    public string Role { get; init; } = "host";
    public string PeerId { get; init; } = Guid.NewGuid().ToString("N")[..12];
    /// <summary>Display name shown to a browser peer in the room member list.</summary>
    public string Name { get; init; } = "mesh-peer";
    /// <summary>Worker（中继与信令）的基地址；留空表示不经过 Worker，只连自建后端。</summary>
    public string RelayBase { get; init; } = "";
    /// <summary>自建后端的基地址；默认指向本机 Docker 镜像的端口。</summary>
    public string ApiBase { get; init; } = "http://127.0.0.1:8080";
    public bool ForceRelay { get; init; }
    /// <summary>Skip direct hole punching and go to TURN first (debugging / acceptance).</summary>
    public bool ForceTurn { get; init; }
    public int PunchSeconds { get; init; } = 4;
    /// <summary>选路结束之后还要继续低频打洞多久（秒）。中继兜底期间把 NAT 映射保持打开。</summary>
    public int PunchBackgroundSeconds { get; init; } = 30;
    public int HandshakeSeconds { get; init; } = 25;
    public int RelayWaitSeconds { get; init; } = 12;
    public int TurnSeconds { get; init; } = 5;
    /// <summary>TURN server as "turn:host:port". When null the backend's /v1/config is queried.</summary>
    public string? TurnUrl { get; init; }
    public string? TurnUsername { get; init; }
    public string? TurnPassword { get; init; }
    public string[] StunServers { get; init; } = ["stun.cloudflare.com:3478", "stun.l.google.com:19302"];
    public IPEndPoint? TunnelListen { get; init; }
    public IPEndPoint? TunnelTarget { get; init; }
    /// <summary>"host:port" the peer should dial for every stream this node forwards (loopback only).</summary>
    public string? TunnelOpenTarget { get; init; }
}

/// <summary>
/// One mesh participant: signaling -> ECDH -> hole punching -> relay fallback -> voice + tunnel.
/// </summary>
public sealed class MeshNode : IAsyncDisposable
{
    private const string Alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    private readonly MeshOptions _options;
    private readonly List<string> _errors = new();
    private readonly List<IPEndPoint> _localCandidates = new();
    private readonly List<IPEndPoint> _peerCandidates = new();
    private readonly object _candidateGate = new();
    private readonly object _pendingGate = new();
    private readonly Queue<byte[]> _pendingAudio = new();
    private const int MaxPendingAudio = 128;

    private SignalingClient? _signaling;
    private UdpPath? _udp;
    private RelayPath? _relay;
    private TurnClient? _turn;
    private MeshLink? _link;
    private KeyPair? _keys;
    private string? _peerKey;
    private string _peerId = "";
    private VoiceSession? _voice;
    private TunnelForwarder? _tunnelListener;
    private TunnelTarget? _tunnelTarget;
    private readonly object _tunnelGate = new();
    private CancellationTokenSource? _keepaliveCts;
    private Task? _keepaliveLoop;
    private long _lastHelloMs;
    private bool _relayPeerPresent;
    private bool _peerRelayOnly;
    private IPEndPoint? _localRelayed;
    private IPEndPoint? _peerRelayed;

    public string RoomCode { get; }
    public string PublicRoomId { get; }
    public string PeerId => _options.PeerId;
    public string RemotePeerId => _peerId;
    public PathKind Path => _link?.Path ?? PathKind.None;
    public string? PathDetail => _link?.PathDetail;
    public string SignalingKind { get; private set; } = "none";
    public string SignalingUrl { get; private set; } = "";
    public string CryptoSuite => "ECDH-P256+HKDF-SHA256+AES-256-GCM";

    /// <summary>Stream id marker that separates the host's tunnel streams from the guest's.</summary>
    private uint StreamBit =>
        string.Equals(_options.Role, "host", StringComparison.OrdinalIgnoreCase) ? 0x80000000u : 0u;
    public VoiceSession? Voice => _voice;
    public TunnelForwarder? TunnelListener => _tunnelListener;
    public TunnelTarget? TunnelTarget => _tunnelTarget;
    public bool TunnelEnabled => _tunnelListener is not null || _tunnelTarget is not null;
    public IPEndPoint? RelayedEndpoint => _localRelayed;
    /// <summary>UDP 通道收到的数据报数、解不开的数与最近一个来源（验收与排障用）。</summary>
    public int UdpReceived => _udp?.ReceivedCount ?? 0;
    public int UdpUndecryptable => _link?.UndecryptableCount ?? 0;
    public IPEndPoint? UdpLastFrom => _udp?.LastFrom;
    public IReadOnlyList<string> Errors => _errors;
    public IReadOnlyList<IPEndPoint> LocalCandidates { get { lock (_candidateGate) return _localCandidates.ToArray(); } }
    public IReadOnlyList<IPEndPoint> PeerCandidates { get { lock (_candidateGate) return _peerCandidates.ToArray(); } }

    public MeshNode(MeshOptions options)
    {
        _options = options;
        RoomCode = NormalizeRoomCode(options.RoomCode)
                   ?? throw new ArgumentException($"bad room code: {options.RoomCode}");
        PublicRoomId = PublicRoomIdOf(RoomCode);
    }

    public static string? NormalizeRoomCode(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var chars = raw.ToUpperInvariant().Where(char.IsLetterOrDigit).ToArray();
        if (chars.Length != 16) return null;
        foreach (var c in chars)
        {
            if (!Alphabet.Contains(c)) return null;
        }

        return string.Join('-', Enumerable.Range(0, 4).Select(i => new string(chars, i * 4, 4)));
    }

    public static string PublicRoomIdOf(string code)
    {
        var parts = code.Split('-');
        return $"{parts[0]}-{parts[1]}";
    }

    public async Task StartAsync(CancellationToken ct)
    {
        _keys = new KeyPair();

        if (!await ConnectSignalingAsync(ct))
        {
            throw new InvalidOperationException("signaling unreachable (worker and self-hosted fallback both failed)");
        }

        // UDP socket + candidate gathering (host + loopback + STUN server-reflexive).
        _udp = new UdpPath(0);
        var port = _udp.Local.Port;
        lock (_candidateGate)
        {
            _localCandidates.Add(new IPEndPoint(IPAddress.Loopback, port));
            foreach (var address in LocalIPv4()) _localCandidates.Add(new IPEndPoint(address, port));
        }

        var stunServers = new List<IPEndPoint>();
        foreach (var stun in _options.StunServers)
        {
            try
            {
                var parts = stun.Split(':');
                var addresses = await Dns.GetHostAddressesAsync(parts[0], ct);
                stunServers.Add(new IPEndPoint(
                    addresses.First(a => a.AddressFamily == AddressFamily.InterNetwork),
                    int.Parse(parts[1])));
            }
            catch (Exception ex)
            {
                _errors.Add($"stun {stun}: {ex.Message}");
            }
        }

        if (stunServers.Count > 0)
        {
            var mapped = await _udp.DiscoverAllAsync(stunServers, ct);
            lock (_candidateGate) _localCandidates.AddRange(mapped);
            if (mapped.Count == 0) _errors.Add("stun: no server-reflexive candidate discovered");
        }

        _udp.Start();

        await HandshakeAsync(ct);

        var shared = _keys.DeriveSharedSecret(_peerKey!);
        _link = new MeshLink(MeshCrypto.Create(shared, RoomCode, string.Equals(_options.Role, "host", StringComparison.OrdinalIgnoreCase)));
        _link.AttachUdp(_udp);
        _link.OnFrame += OnFrame;
        _link.OnPathChanged += path => _ = AnnouncePathAsync(path, CancellationToken.None);

        var p2p = !_options.ForceTurn && await PunchAsync(ct);
        if (!p2p && !await PunchViaTurnAsync(ct) && !await ConnectRelayAsync(ct))
        {
            throw new InvalidOperationException("no path: p2p, TURN and both relays failed");
        }

        StartBackgroundPunch(ct);

        _keepaliveCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        _keepaliveLoop = Task.Run(() => KeepaliveLoopAsync(_keepaliveCts.Token), CancellationToken.None);

        await SetTunnelAsync(true);
    }

    /// <summary>
    /// Starts or stops the tunnel endpoints this node was configured with. The peer drives this
    /// through an authenticated ctrl frame, so the room UI switch really opens and closes the tunnel.
    /// </summary>
    public async Task SetTunnelAsync(bool on)
    {
        TunnelForwarder? listener;
        TunnelTarget? target;
        lock (_tunnelGate)
        {
            if (on)
            {
                if (_link is null) return;
                if (_options.TunnelListen is not null && _tunnelListener is null)
                {
                    _tunnelListener = new TunnelForwarder(_link, _options.TunnelListen, StreamBit, _options.TunnelOpenTarget);
                    _tunnelListener.Start();
                }

                if (_options.TunnelTarget is not null && _tunnelTarget is null)
                {
                    _tunnelTarget = new TunnelTarget(_link, _options.TunnelTarget);
                }

                return;
            }

            listener = _tunnelListener;
            target = _tunnelTarget;
            _tunnelListener = null;
            _tunnelTarget = null;
        }

        if (listener is not null) await listener.DisposeAsync();
        if (target is not null) await target.DisposeAsync();
    }

    public VoiceSession CreateVoice(IAudioCodec codec, IAudioCapturer capture, IAudioRenderer renderer)
    {
        if (_link is null) throw new InvalidOperationException("node is not started");
        _voice = new VoiceSession(_link, codec, capture, renderer);

        // Frames that arrived before the session existed are replayed, so a fast peer never
        // loses audio just because the local voice session was created a moment later.
        lock (_pendingGate)
        {
            while (_pendingAudio.Count > 0) _voice.OnAudioFrame(_pendingAudio.Dequeue());
        }

        return _voice;
    }

    public async Task SendCtrlAsync(string text, CancellationToken ct)
    {
        if (_link is null) return;
        await _link.SendAsync(FrameKind.Ctrl, Encoding.UTF8.GetBytes(text), ct);
    }

    // ── signaling ───────────────────────────────────────────────────────────
    private async Task<bool> ConnectSignalingAsync(CancellationToken ct)
    {
        // 没配 Worker 地址就只连自建后端。
        var relayBase = _options.RelayBase.TrimEnd('/');
        if (relayBase.Length > 0)
        {
            var cfUrl = $"{relayBase}/signal/{PublicRoomId}?peer={_options.PeerId}&role={_options.Role}";
            var cf = new SignalingClient(cfUrl, "cf");
            if (await cf.TryConnectAsync(ct))
            {
                AttachSignaling(cf, "cf", cfUrl);
                return true;
            }

            await cf.DisposeAsync();
        }

        var apiBase = _options.ApiBase.TrimEnd('/')
            .Replace("https://", "wss://", StringComparison.OrdinalIgnoreCase)
            .Replace("http://", "ws://", StringComparison.OrdinalIgnoreCase);
        var selfUrl = $"{apiBase}/ws/room/{RoomCode}?peer={_options.PeerId}&role={_options.Role}";
        var self = new SignalingClient(selfUrl, "self");
        if (await self.TryConnectAsync(ct))
        {
            AttachSignaling(self, "self", selfUrl);
            return true;
        }

        await self.DisposeAsync();
        _errors.Add("signaling: worker and self-hosted fallback both failed");
        return false;
    }

    private void AttachSignaling(SignalingClient client, string kind, string url)
    {
        _signaling = client;
        SignalingKind = kind;
        SignalingUrl = url;
        client.OnMessage += OnSignal;
        client.OnClosed += reason => _errors.Add($"signaling closed: {reason}");
    }

    private void OnSignal(JsonObject message)
    {
        var type = message["t"]?.GetValue<string>();
        switch (type)
        {
            case "peer-joined":
                _ = SendHelloAsync(CancellationToken.None);
                break;
            case "hello":
                HandleHello(message);
                break;
            case "ctrl":
            case "joined":
            case "pong":
            case "peer-left":
            default:
                break;
        }
    }

    private void HandleHello(JsonObject message)
    {
        var pub = message["pub"]?.GetValue<string>();
        if (!string.IsNullOrEmpty(pub)) _peerKey = pub;

        var peer = message["peer"]?.GetValue<string>();
        if (!string.IsNullOrEmpty(peer)) _peerId = peer;

        // A browser peer has no UDP socket: it can only be reached through the WebSocket relay.
        if (message["relay"]?.GetValue<bool>() == true) _peerRelayOnly = true;

        if (message["cands"] is JsonArray cands)
        {
            lock (_candidateGate)
            {
                _peerCandidates.Clear();
                _peerRelayed = null;
                foreach (var candidate in cands)
                {
                    if (candidate is not JsonObject o) continue;
                    var ip = o["ip"]?.GetValue<string>();
                    var port = o["port"]?.GetValue<int>() ?? 0;
                    if (string.IsNullOrEmpty(ip) || port <= 0) continue;
                    if (!IPAddress.TryParse(ip, out var address)) continue;
                    if (o["relay"]?.GetValue<bool>() == true) _peerRelayed = new IPEndPoint(address, port);
                    else _peerCandidates.Add(new IPEndPoint(address, port));
                }
            }
        }

        // Always answer, even after our own handshake is done: a browser peer that joins later
        // has no other way to learn our public key. The reply bypasses the rate limit, because
        // the peer sends exactly one hello and would otherwise wait forever.
        _ = SendHelloAsync(CancellationToken.None, force: true);
    }

    private async Task SendHelloAsync(CancellationToken ct, bool force = false)
    {
        if (_signaling is null || _keys is null) return;

        var now = Environment.TickCount64;
        var last = Interlocked.Read(ref _lastHelloMs);
        if (!force && now - last < 250) return;
        Interlocked.Exchange(ref _lastHelloMs, now);

        var candidates = new JsonArray();
        foreach (var candidate in LocalCandidates)
        {
            candidates.Add(new JsonObject { ["ip"] = candidate.Address.ToString(), ["port"] = candidate.Port });
        }

        if (_localRelayed is not null)
        {
            candidates.Add(new JsonObject
            {
                ["ip"] = _localRelayed.Address.ToString(),
                ["port"] = _localRelayed.Port,
                ["relay"] = true,
            });
        }

        await _signaling.SendAsync(new
        {
            t = "hello",
            peer = _options.PeerId,
            role = _options.Role,
            pub = _keys.PublicKeyBase64,
            cands = candidates,
        }, ct);
    }

    private async Task HandshakeAsync(CancellationToken ct)
    {
        // 信令一连上就可能已经回过对端的 hello（那时 STUN 映射地址还没出来，对端拿不到公网候选），
        // 所以候选地址收集完之后必须再报一次，否则对端只会往内网地址打洞。
        await SendHelloAsync(ct, force: true);

        var deadline = DateTime.UtcNow.AddSeconds(_options.HandshakeSeconds);
        while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
        {
            if (_peerKey is not null && (PeerCandidates.Count > 0 || _peerRelayOnly)) break;
            await SendHelloAsync(ct);
            await Task.Delay(400, ct);
        }

        if (_peerKey is null) throw new TimeoutException("peer public key was not received");
        if (PeerCandidates.Count == 0 && !_peerRelayOnly) _errors.Add("peer did not advertise any candidate");
    }

    // ── path selection ──────────────────────────────────────────────────────
    private async Task<bool> PunchAsync(CancellationToken ct)
    {
        if (_options.ForceRelay || _udp is null || _link is null || _peerRelayOnly || PeerCandidates.Count == 0) return false;

        var body = Encoding.UTF8.GetBytes("PUNCH");
        var deadline = DateTime.UtcNow.AddSeconds(_options.PunchSeconds);
        while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
        {
            foreach (var candidate in PeerCandidates)
            {
                try
                {
                    await _link.PunchAsync(body, candidate, ct);
                }
                catch (Exception ex)
                {
                    _errors.Add($"punch {candidate}: {ex.Message}");
                }
            }

            if (_link.Path == PathKind.P2P) return true;
            await Task.Delay(150, ct);
        }

        return _link.Path == PathKind.P2P;
    }

    /// <summary>
    /// Background hole punching: keep sending low-rate punch frames towards the peer's candidates even
    /// after the relay took over. Address-restricted and symmetric NATs only let the peer's inbound
    /// packets through while this side keeps talking to that address, and a punch that arrives late
    /// still promotes the link to P2P (HandleUdp does that on any valid frame).
    /// </summary>
    private void StartBackgroundPunch(CancellationToken ct)
    {
        if (_options.ForceRelay || _udp is null || _link is null || _peerRelayOnly || PeerCandidates.Count == 0) return;
        if (_options.PunchBackgroundSeconds <= 0) return;

        var link = _link;
        var body = Encoding.UTF8.GetBytes("PUNCH");
        _ = Task.Run(async () =>
        {
            var deadline = DateTime.UtcNow.AddSeconds(_options.PunchBackgroundSeconds);
            while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested && link.Path != PathKind.P2P)
            {
                foreach (var candidate in PeerCandidates)
                {
                    try
                    {
                        await link.PunchAsync(body, candidate, ct);
                    }
                    catch (Exception)
                    {
                        // the path may be switching; punching is best effort
                    }
                }

                try
                {
                    await Task.Delay(1000, ct);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }, CancellationToken.None);
    }

    /// <summary>
    /// Second choice after direct hole punching: a UDP relay through TURN. The allocation is
    /// announced to the peer as a candidate, and both sides punch towards each other's relayed
    /// address, so the path does not depend on the NAT type at all.
    /// </summary>
    private async Task<bool> PunchViaTurnAsync(CancellationToken ct)
    {
        if (_link is null || _peerRelayOnly || _options.ForceRelay) return false;

        var (server, user, password) = await ResolveTurnAsync(ct);
        if (server is null) return false;

        var turn = new TurnClient(server, user, password);
        turn.OnError += message => _errors.Add($"turn: {message}");
        if (!await turn.TryAllocateAsync(ct))
        {
            _errors.Add($"turn: allocation on {server} failed");
            await turn.DisposeAsync();
            return false;
        }

        _turn = turn;
        _localRelayed = turn.Relayed;
        _link.AttachTurn(turn);

        var body = Encoding.UTF8.GetBytes("PUNCH");
        var startedAt = DateTime.UtcNow;
        var deadline = startedAt.AddSeconds(_options.TurnSeconds);
        var lastHello = DateTime.MinValue;
        while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
        {
            if ((DateTime.UtcNow - lastHello).TotalMilliseconds > 700)
            {
                lastHello = DateTime.UtcNow;
                await SendHelloAsync(ct);
            }

            IPEndPoint? target;
            lock (_candidateGate) target = _peerRelayed;
            if (target is null)
            {
                // The peer has no TURN allocation (or is not there yet): nothing to punch towards.
                if ((DateTime.UtcNow - startedAt).TotalSeconds > 2) break;
            }
            else
            {
                try
                {
                    await _link.PunchViaTurnAsync(body, target, ct);
                }
                catch (Exception ex)
                {
                    _errors.Add($"turn punch {target}: {ex.Message}");
                }
            }

            if (_link.Path == PathKind.RelayTurn) return true;
            await Task.Delay(150, ct);
        }

        return _link.Path == PathKind.RelayTurn;
    }

    private async Task<(IPEndPoint? Server, string User, string Password)> ResolveTurnAsync(CancellationToken ct)
    {
        var url = _options.TurnUrl;
        var user = _options.TurnUsername ?? "";
        var password = _options.TurnPassword ?? "";

        if (string.IsNullOrWhiteSpace(url))
        {
            try
            {
                using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
                using var response = await http.GetAsync($"{_options.ApiBase.TrimEnd('/')}/v1/config", ct);
                if (!response.IsSuccessStatusCode) return (null, "", "");
                if (JsonNode.Parse(await response.Content.ReadAsStringAsync(ct)) is not JsonObject config) return (null, "", "");
                if (config["turn"] is not JsonArray turn || turn.Count == 0 || turn[0] is not JsonObject first) return (null, "", "");

                url = first["urls"] switch
                {
                    JsonArray many => many.Count > 0 ? many[0]?.GetValue<string>() : null,
                    JsonValue single => single.GetValue<string>(),
                    _ => null,
                };
                user = first["username"]?.GetValue<string>() ?? "";
                password = first["credential"]?.GetValue<string>() ?? "";
            }
            catch (Exception ex)
            {
                _errors.Add($"turn config: {ex.Message}");
                return (null, "", "");
            }
        }

        var server = TurnClient.ParseUrl(url);
        if (server is null)
        {
            if (!string.IsNullOrWhiteSpace(url)) _errors.Add($"turn: unsupported url '{url}'");
            return (null, "", "");
        }

        return (server, user, password);
    }

    private async Task<bool> ConnectRelayAsync(CancellationToken ct)
    {
        if (_link is null) return false;

        // 没配 Worker 地址就只连自建后端。
        var relayBase = _options.RelayBase.TrimEnd('/');
        if (relayBase.Length > 0)
        {
            var cfUrl = $"{relayBase}/relay/{PublicRoomId}?peer={_options.PeerId}&role={_options.Role}";
            var cf = new RelayPath(cfUrl);
            if (await cf.TryConnectAsync(ct))
            {
                _relay = cf;
                _link.AttachRelay(cf);
                cf.OnText += HandleRelayText;
                _link.UseRelay(PathKind.RelayCf, cfUrl);
                await WaitForRelayPeerAsync(ct);
                return true;
            }

            await cf.DisposeAsync();
        }

        var apiBase = _options.ApiBase.TrimEnd('/')
            .Replace("https://", "wss://", StringComparison.OrdinalIgnoreCase)
            .Replace("http://", "ws://", StringComparison.OrdinalIgnoreCase);
        var selfUrl = $"{apiBase}/ws/relay/{RoomCode}?peer={_options.PeerId}&role={_options.Role}";
        var self = new RelayPath(selfUrl);
        if (await self.TryConnectAsync(ct))
        {
            _relay = self;
            _link.AttachRelay(self);
            self.OnText += HandleRelayText;
            _link.UseRelay(PathKind.RelaySelf, selfUrl);
            await WaitForRelayPeerAsync(ct);
            return true;
        }

        await self.DisposeAsync();
        _errors.Add("relay: worker and self-hosted fallback both failed");
        return false;
    }

    private void HandleRelayText(string text)
    {
        try
        {
            if (JsonNode.Parse(text) is not JsonObject message) return;
            var type = message["t"]?.GetValue<string>();
            switch (type)
            {
                case "joined":
                    _relayPeerPresent = message["peers"] is JsonArray peers && peers.Count >= 2;
                    break;
                case "peer-joined":
                    _relayPeerPresent = true;
                    break;
                case "peer-left":
                    _relayPeerPresent = false;
                    break;
            }
        }
        catch (JsonException)
        {
            // not a control message
        }
    }

    /// <summary>
    /// The relay drops frames while the peer is not attached to the same room yet, so wait for
    /// the Durable Object to announce the peer before the caller starts sending.
    /// </summary>
    private async Task WaitForRelayPeerAsync(CancellationToken ct)
    {
        var deadline = DateTime.UtcNow.AddSeconds(_options.RelayWaitSeconds);
        while (!_relayPeerPresent && DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
        {
            await Task.Delay(100, ct);
        }

        if (!_relayPeerPresent) _errors.Add("relay peer did not attach within the wait window");
    }

    private async Task AnnouncePathAsync(PathKind path, CancellationToken ct)
    {
        if (_signaling is null) return;
        try
        {
            await _signaling.SendAsync(new
            {
                t = "ctrl",
                path = PathNames.Display(path),
                detail = _link?.PathDetail ?? string.Empty,
                peer = _options.PeerId,
            }, ct);
        }
        catch (Exception)
        {
            // best effort, the UI badge is cosmetic
        }
    }

    private async Task KeepaliveLoopAsync(CancellationToken ct)
    {
        var body = Encoding.UTF8.GetBytes("KEEPALIVE");
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (_link is not null && _link.Path != PathKind.None) await _link.SendAsync(FrameKind.Ctrl, body, ct);
            }
            catch (Exception)
            {
                // path may be switching
            }

            try
            {
                await Task.Delay(2000, ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    // ── inbound frames ──────────────────────────────────────────────────────
    private void OnFrame(FrameKind kind, byte[] body)
    {
        switch (kind)
        {
            case FrameKind.Audio:
                if (_voice is not null)
                {
                    _voice.OnAudioFrame(body);
                }
                else
                {
                    lock (_pendingGate)
                    {
                        if (_pendingAudio.Count < MaxPendingAudio) _pendingAudio.Enqueue(body);
                    }
                }

                break;
            case FrameKind.Tunnel:
            {
                // The top bit of the stream id tells our own streams from the peer's, so a node can
                // expose a local service and consume a remote one at the same time.
                if (!TunnelFrame.TryUnpack(body, out var streamId, out _, out _)) break;
                var mine = (streamId & 0x80000000u) == StreamBit;
                if (mine && _tunnelListener is not null) _ = _tunnelListener.OnFrameAsync(body);
                else if (!mine && _tunnelTarget is not null) _ = _tunnelTarget.OnFrameAsync(body);
                else if (_tunnelListener is not null) _ = _tunnelListener.OnFrameAsync(body);
                else if (_tunnelTarget is not null) _ = _tunnelTarget.OnFrameAsync(body);
                break;
            }
            case FrameKind.Ctrl:
                _ = HandleCtrlAsync(body);
                break;
            default:
                break;
        }
    }

    /// <summary>
    /// Authenticated control frames from the peer. "PUNCH" / "KEEPALIVE" are plain text; everything
    /// else is JSON: the tunnel switch, plus ping/pong (link RTT), chat (with an ack) and profile.
    /// </summary>
    private async Task HandleCtrlAsync(byte[] body)
    {
        JsonObject? message;
        try
        {
            message = JsonNode.Parse(body) as JsonObject;
        }
        catch (JsonException)
        {
            return;
        }

        if (message is null) return;

        switch (message["t"]?.GetValue<string>())
        {
            case "ping":
            {
                var at = message["at"] is JsonValue value && value.TryGetValue<double>(out var sentAt) ? sentAt : 0d;
                await TrySendCtrlAsync(new { t = "pong", at });
                return;
            }
            case "chat":
            {
                var id = message["id"]?.GetValue<string>();
                var text = message["text"]?.GetValue<string>();
                if (!string.IsNullOrEmpty(text)) Console.WriteLine($"[mesh-peer] chat: {text}");
                if (!string.IsNullOrEmpty(id)) await TrySendCtrlAsync(new { t = "chat-ack", id });
                return;
            }
            case "profile":
                await TrySendCtrlAsync(new
                {
                    t = "profile",
                    name = _options.Name,
                    device = Environment.MachineName,
                    peer = _options.PeerId,
                    engine = true,
                });
                return;
            case "voice":
                return;
        }

        if (message["tunnel"] is not JsonValue flag || !flag.TryGetValue<bool>(out var on)) return;

        await SetTunnelAsync(on);
        await TrySendCtrlAsync(new
        {
            t = "ctrl",
            peer = _options.PeerId,
            tunnel = TunnelEnabled,
            listen = _options.TunnelListen?.ToString(),
            target = _options.TunnelTarget?.ToString(),
        });
    }

    private async Task TrySendCtrlAsync(object message)
    {
        try
        {
            await SendCtrlAsync(JsonSerializer.Serialize(message), CancellationToken.None);
        }
        catch (Exception)
        {
            // the path may be switching; the peer retries on its next message
        }
    }

    private static IEnumerable<IPAddress> LocalIPv4()
    {
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up) continue;
            foreach (var unicast in nic.GetIPProperties().UnicastAddresses)
            {
                if (unicast.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(unicast.Address))
                {
                    yield return unicast.Address;
                }
            }
        }
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            _keepaliveCts?.Cancel();
            if (_keepaliveLoop is not null) await _keepaliveLoop;
        }
        catch (Exception) { }

        if (_voice is not null) await _voice.DisposeAsync();
        if (_tunnelListener is not null) await _tunnelListener.DisposeAsync();
        if (_tunnelTarget is not null) await _tunnelTarget.DisposeAsync();
        if (_signaling is not null) await _signaling.DisposeAsync();
        if (_link is not null) await _link.DisposeAsync();
        else
        {
            if (_udp is not null) await _udp.DisposeAsync();
            if (_relay is not null) await _relay.DisposeAsync();
        }

        if (_turn is not null) await _turn.DisposeAsync();

        _keys?.Dispose();
    }
}
