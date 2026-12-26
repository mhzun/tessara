using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MeshSignal;
using Microsoft.Extensions.FileProviders;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddSingleton<RoomStore>();
builder.Services.AddSingleton<SocialStore>();
// 允许的页面来源：默认放开（页面与后端同源时用不到）；分开部署时用 MESH_ALLOWED_ORIGINS 收紧，逗号分隔。
// 桌面壳（WebView2 的自定义协议）始终放行。
var allowedOrigins = (Environment.GetEnvironmentVariable("MESH_ALLOWED_ORIGINS") ?? "*")
    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
{
    p.SetIsOriginAllowed(origin =>
    {
        if (string.IsNullOrEmpty(origin)) return true;
        if (allowedOrigins.Contains("*")) return true;
        if (origin.Equals("tauri://localhost", StringComparison.OrdinalIgnoreCase)) return true;
        if (origin.EndsWith("://tauri.localhost", StringComparison.OrdinalIgnoreCase)) return true;
        return allowedOrigins.Contains(origin, StringComparer.OrdinalIgnoreCase);
    })
    .AllowAnyHeader()
    .AllowAnyMethod();
}));

var app = builder.Build();
app.UseCors();
app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(20) });

// 页面与后端同源部署（Docker 镜像）：直接托管构建好的前端。目录不存在就不托管，只当纯后端用。
var staticDir = Environment.GetEnvironmentVariable("MESH_STATIC_DIR");
var webRoot = string.IsNullOrWhiteSpace(staticDir) ? Path.Combine(builder.Environment.ContentRootPath, "wwwroot") : staticDir;
var hasStatic = Directory.Exists(webRoot);
if (hasStatic)
{
    var files = new PhysicalFileProvider(webRoot);
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = files });
    app.UseStaticFiles(new StaticFileOptions
    {
        FileProvider = files,
        OnPrepareResponse = ctx =>
        {
            // 带哈希的构建产物可以一直缓存；入口页每次都回源，免得发版后还拿到旧壳。
            ctx.Context.Response.Headers.CacheControl = ctx.Context.Request.Path.StartsWithSegments("/assets")
                ? "public, max-age=31536000, immutable"
                : "no-cache";
        },
    });
}

var store = app.Services.GetRequiredService<RoomStore>();
var social = app.Services.GetRequiredService<SocialStore>();

// 过期成员、房间与用户由后台定时清理；列表与心跳也会顺带清一次。
_ = Task.Run(async () =>
{
    while (true)
    {
        await Task.Delay(TimeSpan.FromSeconds(30));
        store.Prune();
        social.Prune();
    }
});

// ── REST：基础 ─────────────────────────────────────────────────────────────
app.MapGet("/healthz", () => Results.Json(new { status = "ok", service = "mesh-signal" }));

app.MapGet("/v1/version", () => Results.Json(new
{
    version = "0.10.0",
    protocol = "mesh-v1",
    maxPeers = RoomStore.MaxPeers,
    builtAt = "2026-12-14",
}));

app.MapGet("/v1/config", () => Results.Json(new
{
    stun = StunConfig.Servers,
    turn = StunConfig.Turn,
    codec = new { name = "opus", sampleRate = 48000, channels = 2, frameMs = 20, bitrate = 32000 },
    crypto = new { kex = "ECDH-P256", kdf = "HKDF-SHA256", aead = "AES-256-GCM" },
    // 中继端点由部署者配置：没配的那个是 null，页面不会显示它。self 留空表示「与页面同源」。
    relay = new
    {
        cf = Api.Env("MESH_CF_RELAY"),
        self = Api.Env("MESH_SELF_RELAY"),
    },
}));

// ── REST：房间 ─────────────────────────────────────────────────────────────
app.MapPost("/v1/rooms", async (HttpContext ctx) =>
{
    var body = await Api.ReadJsonAsync(ctx); // 空请求体也合法（引擎与旧版前端不带任何字段）
    var record = Api.User(social, body?["user"] as JsonObject);

    var room = store.Create();
    if (record is not null)
    {
        room.HostUserId = record.Id;
        room.HostName = record.Name;
        room.HostColor = record.Color;
        room.HostAvatar = record.Avatar;
        room.Name = SocialStore.Text(Api.Str(body?["name"]), 32) ?? $"{record.Name} 的房间";
    }

    room.Game = SocialStore.Text(Api.Str(body?["game"]), 24);
    room.Locked = Api.Bool(body?["locked"]);
    room.Voice = body?["voice"] is null || Api.Bool(body["voice"]);
    room.Note = SocialStore.Text(Api.Str(body?["note"]), 60);

    return Results.Json(new
    {
        code = room.Code,
        publicRoomId = room.Id,
        createdAt = room.CreatedAt,
        stun = StunConfig.Servers,
        turn = StunConfig.Turn,
        room = Registry.RoomJson(room),
    });
});

// 公开列表：只列仍有成员在线的房间。
app.MapGet("/v1/rooms", (string? game, bool? voice, string? sort) =>
{
    IEnumerable<Room> rooms = store.Prune();
    if (!string.IsNullOrEmpty(game)) rooms = rooms.Where(room => room.Game == game);
    if (voice == true) rooms = rooms.Where(room => room.Voice);

    var list = rooms.ToList();
    list = (sort ?? "ping") switch
    {
        "players" => list.OrderByDescending(Registry.Players).ThenBy(room => room.CreatedAt).ToList(),
        "new" => list.OrderByDescending(room => room.CreatedAt).ToList(),
        _ => list.OrderBy(room => Registry.Ping(room) == 0 ? int.MaxValue : Registry.Ping(room)).ToList(),
    };

    return Results.Json(new
    {
        rooms = list.Select(Registry.RoomJson).ToArray(),
        total = list.Count,
        online = social.OnlineCount(),
    });
});

app.MapGet("/v1/rooms/{code}", (string code, string? userId) =>
{
    var normalized = RoomStore.Normalize(code);
    if (normalized is null) return Results.Json(new { error = "bad_room_code" }, statusCode: 400);

    var room = store.Find(normalized);
    var peers = room is null
        ? Array.Empty<object>()
        : room.Peers.Values
            .Where(p => p.Kind == "signal")
            .Select(p => new { p.PeerId, p.Role, joinedAt = p.JoinedAt, lastSeen = p.LastSeen })
            .ToArray();

    var (canJoin, reason) = room is null ? (false, "ROOM_NOT_FOUND") : Registry.CanJoin(room, social, userId);

    return Results.Json(new
    {
        code = normalized,
        publicRoomId = RoomStore.PublicId(normalized),
        exists = room is not null,
        peers,
        stun = StunConfig.Servers,
        turn = StunConfig.Turn,
        room = room is null ? null : Registry.RoomJson(room),
        members = room is null ? Array.Empty<object>() : Registry.PruneMembers(room).Select(Registry.MemberJson).ToArray(),
        canJoin,
        reason,
    });
});

app.MapPost("/v1/rooms/{code}/join", async (string code, HttpContext ctx) =>
{
    var normalized = RoomStore.Normalize(code);
    if (normalized is null) return Api.Fail(400, "INVALID_CODE", "房间码格式不对");
    var room = store.Find(normalized);
    if (room is null) return Api.Fail(404, "ROOM_NOT_FOUND", "房间不存在或已关闭");
    if (await Api.ReadJsonAsync(ctx) is not JsonObject body) return Api.Fail(400, "BAD_JSON", "请求体不是 JSON");

    var user = Api.User(social, body["user"] as JsonObject);
    if (user is null) return Api.Fail(400, "INVALID_USER", "好友码格式不对");

    var (canJoin, reason) = Registry.CanJoin(room, social, user.Id);
    if (!canJoin)
    {
        return reason == "ROOM_LOCKED"
            ? Api.Fail(403, reason, "房间仅限房主的好友加入")
            : Api.Fail(409, reason ?? "ROOM_FULL", "房间已满（一个房间最多两台设备）");
    }

    return Results.Json(new { room = Registry.RoomJson(room), members = Registry.PruneMembers(room).Select(Registry.MemberJson).ToArray() });
});

// 成员心跳：浏览器端每 15 秒一次；它看到但没有好友码的对端（原生引擎）由 seen 顺带报上来。
app.MapPost("/v1/rooms/{code}/heartbeat", async (string code, HttpContext ctx) =>
{
    var normalized = RoomStore.Normalize(code);
    if (normalized is null) return Api.Fail(400, "INVALID_CODE", "房间码格式不对");
    var room = store.Find(normalized);
    if (room is null) return Api.Fail(404, "ROOM_NOT_FOUND", "房间不存在或已关闭");
    if (await Api.ReadJsonAsync(ctx) is not JsonObject body) return Api.Fail(400, "BAD_JSON", "请求体不是 JSON");

    var user = Api.User(social, body["user"] as JsonObject);
    if (user is null) return Api.Fail(400, "INVALID_USER", "好友码格式不对");

    var now = DateTimeOffset.UtcNow;
    var peerId = SocialStore.Text(Api.Str(body["peerId"]), 40) ?? "";
    // 别的端可能先用 seen 报过这个 peerId（占位成员），本端登记时把占位去掉，避免同一端算两次。
    if (peerId.Length > 0) room.Members.TryRemove($"peer:{peerId}", out _);
    room.Members[user.Id] = new RoomMember
    {
        Id = user.Id,
        PeerId = peerId,
        Name = user.Name,
        Initial = Registry.Initial(user.Name),
        Color = user.Color,
        Avatar = user.Avatar,
        Device = user.Device,
        Role = Api.Str(body["role"]) == "host" ? "host" : "guest",
        Muted = Api.Bool(body["muted"]),
        Speaking = Api.Bool(body["speaking"]),
        Rtt = Math.Clamp(Api.Int(body["rtt"]), 0, 60000),
        Path = Registry.Path(Api.Str(body["path"])),
        LastSeen = now,
    };
    user.RoomCode = room.Code;

    if (body["seen"] is JsonArray seen)
    {
        foreach (var item in seen.OfType<JsonObject>())
        {
            var seenPeer = SocialStore.Text(Api.Str(item["peerId"]), 40);
            if (string.IsNullOrEmpty(seenPeer)) continue;
            if (room.Members.Values.Any(member => member.PeerId == seenPeer)) continue;
            var name = SocialStore.Text(Api.Str(item["name"]), 16) ?? "";
            room.Members[$"peer:{seenPeer}"] = new RoomMember
            {
                Id = $"peer:{seenPeer}",
                PeerId = seenPeer,
                Name = name,
                Initial = Registry.Initial(name),
                Color = SocialStore.Color(Api.Str(item["color"])) ?? "#8b7bff",
                Device = SocialStore.Text(Api.Str(item["device"]), 40) ?? "",
                Role = Api.Str(item["role"]) == "host" ? "host" : "guest",
                Path = "None",
                LastSeen = now,
            };
        }
    }

    room.LastActive = now;
    var members = Registry.PruneMembers(room);
    return Results.Json(new { room = Registry.RoomJson(room), members = members.Select(Registry.MemberJson).ToArray() });
});

app.MapPost("/v1/rooms/{code}/leave", async (string code, HttpContext ctx) =>
{
    var normalized = RoomStore.Normalize(code);
    if (normalized is null) return Api.Fail(400, "INVALID_CODE", "房间码格式不对");
    if (await Api.ReadJsonAsync(ctx) is not JsonObject body) return Api.Fail(400, "BAD_JSON", "请求体不是 JSON");

    var userId = Api.Str(body["userId"]);
    var peerId = SocialStore.Text(Api.Str(body["peerId"]), 40);
    var room = store.Find(normalized);
    if (room is not null)
    {
        if (userId is not null) room.Members.TryRemove(userId, out _);
        if (peerId is not null) room.Members.TryRemove($"peer:{peerId}", out _);
        room.LastActive = DateTimeOffset.UtcNow;
    }

    if (social.Find(userId) is { } user && user.RoomCode == normalized) user.RoomCode = null;
    return Results.Json(new { ok = true });
});

app.MapPatch("/v1/rooms/{code}", async (string code, HttpContext ctx) =>
{
    var normalized = RoomStore.Normalize(code);
    if (normalized is null) return Api.Fail(400, "INVALID_CODE", "房间码格式不对");
    var room = store.Find(normalized);
    if (room is null) return Api.Fail(404, "ROOM_NOT_FOUND", "房间不存在或已关闭");
    if (await Api.ReadJsonAsync(ctx) is not JsonObject body) return Api.Fail(400, "BAD_JSON", "请求体不是 JSON");

    var userId = Api.Str(body["userId"]);
    if (room.HostUserId.Length == 0 || userId != room.HostUserId) return Api.Fail(403, "NOT_HOST", "只有房主可以修改房间");

    if (body.ContainsKey("name")) room.Name = SocialStore.Text(Api.Str(body["name"]), 32) ?? room.Name;
    if (body.ContainsKey("game")) room.Game = SocialStore.Text(Api.Str(body["game"]), 24);
    if (body.ContainsKey("locked")) room.Locked = Api.Bool(body["locked"]);
    if (body.ContainsKey("voice")) room.Voice = Api.Bool(body["voice"]);
    if (body.ContainsKey("note")) room.Note = SocialStore.Text(Api.Str(body["note"]), 60);

    return Results.Json(new { room = Registry.RoomJson(room) });
});

// 申请加入上锁的房间：请求排进房主的信箱，房主同意（加好友）后对方就能进。
app.MapPost("/v1/rooms/{code}/request", async (string code, HttpContext ctx) =>
{
    var normalized = RoomStore.Normalize(code);
    if (normalized is null) return Api.Fail(400, "INVALID_CODE", "房间码格式不对");
    var room = store.Find(normalized);
    if (room is null) return Api.Fail(404, "ROOM_NOT_FOUND", "房间不存在或已关闭");
    if (await Api.ReadJsonAsync(ctx) is not JsonObject body) return Api.Fail(400, "BAD_JSON", "请求体不是 JSON");

    var user = Api.User(social, body["user"] as JsonObject);
    if (user is null) return Api.Fail(400, "INVALID_USER", "好友码格式不对");
    if (!room.Locked) return Api.Fail(400, "ROOM_OPEN", "房间没有上锁，直接加入即可");
    if (room.HostUserId == user.Id) return Api.Fail(400, "ALREADY_HOST", "你就是房主");

    var host = social.Find(room.HostUserId);
    if (host is null) return Api.Fail(404, "HOST_GONE", "房主不在线");
    host.Requests.Enqueue(new JoinRequest
    {
        Id = $"req_{Guid.NewGuid():N}"[..16],
        From = user.Id,
        FromName = user.Name,
        FromColor = user.Color,
        FromAvatar = user.Avatar,
        Room = room.Code,
        RoomName = room.Name,
    });
    while (host.Requests.Count > 20) host.Requests.TryDequeue(out _);

    return Results.Json(new { ok = true });
});

// ── REST：在线、好友、邀请 ─────────────────────────────────────────────────
app.MapPost("/v1/presence", async (HttpContext ctx) =>
{
    if (await Api.ReadJsonAsync(ctx) is not JsonObject body) return Api.Fail(400, "BAD_JSON", "请求体不是 JSON");
    var user = Api.User(social, body["user"] as JsonObject);
    if (user is null) return Api.Fail(400, "INVALID_USER", "好友码格式不对");

    var roomCode = Api.Str(body["room"]);
    user.RoomCode = roomCode is null ? null : RoomStore.Normalize(roomCode);

    var invites = new List<Invite>();
    while (user.Invites.TryDequeue(out var invite)) invites.Add(invite);
    var requests = new List<JoinRequest>();
    while (user.Requests.TryDequeue(out var request)) requests.Add(request);

    var friends = Registry.FriendIds(user)
        .Select(id => social.Find(id))
        .Where(friend => friend is not null)
        .Select(friend => Registry.FriendJson(friend!, store))
        .ToArray();

    return Results.Json(new
    {
        friends,
        invites,
        requests,
        online = social.OnlineCount(),
        rooms = store.Prune().Count,
    });
});

app.MapPost("/v1/friends", async (HttpContext ctx) =>
{
    if (await Api.ReadJsonAsync(ctx) is not JsonObject body) return Api.Fail(400, "BAD_JSON", "请求体不是 JSON");
    var me = social.Touch(Api.Str(body["userId"]), null, null, null, null);
    if (me is null) return Api.Fail(400, "INVALID_USER", "好友码格式不对");

    var friendId = Api.Str(body["friendId"])?.ToUpperInvariant();
    if (friendId is null || !SocialStore.IsValidId(friendId)) return Api.Fail(400, "INVALID_CODE", "好友码是 8 位字符");
    if (friendId == me.Id) return Api.Fail(400, "SELF", "这是你自己的好友码");

    var friend = social.Find(friendId);
    if (friend is null) return Api.Fail(404, "USER_NOT_FOUND", "找不到这个好友码：对方还没有打开过 Tessara");

    // 好友关系是双向的：一方添加后，双方的列表里都有对方（好友码是线下给的，不需要对方同意）。
    lock (me.Friends) me.Friends.Add(friendId);
    lock (friend.Friends) friend.Friends.Add(me.Id);
    return Results.Json(new { friend = Registry.FriendJson(friend, store) });
});

app.MapDelete("/v1/friends/{userId}/{friendId}", (string userId, string friendId) =>
{
    var me = social.Find(userId);
    if (me is null) return Api.Fail(404, "USER_NOT_FOUND", "找不到这个用户");
    lock (me.Friends) me.Friends.Remove(friendId);
    if (social.Find(friendId) is { } other) lock (other.Friends) other.Friends.Remove(userId);
    return Results.Json(new { ok = true });
});

app.MapPost("/v1/invites", async (HttpContext ctx) =>
{
    if (await Api.ReadJsonAsync(ctx) is not JsonObject body) return Api.Fail(400, "BAD_JSON", "请求体不是 JSON");
    var from = Api.User(social, body["from"] as JsonObject);
    if (from is null) return Api.Fail(400, "INVALID_USER", "好友码格式不对");

    var to = social.Find(Api.Str(body["to"])?.ToUpperInvariant());
    if (to is null) return Api.Fail(404, "USER_NOT_FOUND", "对方还没有打开过 Tessara");

    var room = store.Find(Api.Str(body["room"]));
    if (room is null) return Api.Fail(404, "ROOM_NOT_FOUND", "房间不存在或已关闭");

    to.Invites.Enqueue(new Invite
    {
        Id = $"inv_{Guid.NewGuid():N}"[..16],
        From = from.Id,
        FromName = from.Name,
        FromColor = from.Color,
        FromAvatar = from.Avatar,
        Room = room.Code,
        RoomName = room.Name,
        Game = room.Game,
    });
    while (to.Invites.Count > 20) to.Invites.TryDequeue(out _);

    return Results.Json(new { ok = true });
});

// ── HTTP 信令：WebSocket 被挡时的轮询兜底 ───────────────────────────────────
// POST {t:'join'|'send'|'leave'}，GET ?peer=<id> 取走该端的信箱。Worker 在 /signal/{publicRoomId}
// 上说的是同一套协议，所以客户端可以任选其一兜底。
app.MapGet("/v1/rooms/{code}/signal", (string code, string? peer) =>
{
    var normalized = RoomStore.Normalize(code);
    if (normalized is null) return Results.Json(new { error = "bad_room_code" }, statusCode: 400);

    var room = store.Find(normalized);
    if (room is null) return Results.Json(new { error = "room_not_found" }, statusCode: 404);

    var messages = Array.Empty<JsonNode>();
    if (!string.IsNullOrEmpty(peer))
    {
        if (room.HttpPeers.TryGetValue(peer, out var me)) me.LastSeen = DateTimeOffset.UtcNow;
        if (room.Mailbox.TryRemove(peer, out var queued)) messages = queued.ToArray();
    }

    var peers = Signaling.Snapshot(room, "signal");
    return Results.Json(new
    {
        room = room.Id,
        peers,
        count = peers.Length,
        stun = StunConfig.Servers,
        messages,
        ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
    });
});

app.MapPost("/v1/rooms/{code}/signal", async (string code, HttpContext ctx) =>
{
    var normalized = RoomStore.Normalize(code);
    if (normalized is null) return Results.Json(new { error = "bad_room_code" }, statusCode: 400);

    var room = store.Find(normalized);
    if (room is null) return Results.Json(new { error = "room_not_found" }, statusCode: 404);

    if (await JsonNode.ParseAsync(ctx.Request.Body, cancellationToken: ctx.RequestAborted) is not JsonObject body)
    {
        return Results.Json(new { error = "bad_json" }, statusCode: 400);
    }

    var type = body["t"]?.GetValue<string>();
    var peerId = body["peerId"]?.GetValue<string>() ?? Guid.NewGuid().ToString("N");

    switch (type)
    {
        case "join":
        {
            var role = Signaling.NextRole(room, body["role"]?.GetValue<string>());
            room.HttpPeers[peerId] = new HttpPeer { PeerId = peerId, Role = role };
            await Signaling.BroadcastAsync(room, "signal", new
            {
                t = "peer-joined",
                peerId,
                role,
                peers = Signaling.Snapshot(room, "signal"),
            }, peerId);
            return Results.Json(new { ok = true, room = room.Id, peerId, role, peers = Signaling.Snapshot(room, "signal"), stun = StunConfig.Servers });
        }
        case "send":
        {
            if (body["payload"] is not JsonObject payload) return Results.Json(new { error = "bad_payload" }, statusCode: 400);
            if (room.HttpPeers.TryGetValue(peerId, out var sender)) sender.LastSeen = DateTimeOffset.UtcNow;
            payload["from"] = peerId;
            await Signaling.DeliverAsync(room, "signal", payload.ToJsonString(), peerId, body["to"]?.GetValue<string>(), ctx.RequestAborted);
            return Results.Json(new { ok = true });
        }
        case "leave":
            room.HttpPeers.TryRemove(peerId, out _);
            room.Mailbox.TryRemove(peerId, out _);
            return Results.Json(new { ok = true });
        default:
            return Results.Json(new { error = "unknown_type" }, statusCode: 400);
    }
});

// ── WebSocket：信令兜底（仅在 Worker 不可达时使用）──────────────────────────
app.Map("/ws/room/{code}", async (HttpContext ctx, string code) =>
{
    if (!ctx.WebSockets.IsWebSocketRequest)
    {
        ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
        await ctx.Response.WriteAsync("websocket upgrade required");
        return;
    }

    var room = store.Find(code);
    if (room is null)
    {
        ctx.Response.StatusCode = StatusCodes.Status404NotFound;
        await ctx.Response.WriteAsync("room not found");
        return;
    }

    using var socket = await ctx.WebSockets.AcceptWebSocketAsync();
    await Signaling.RunAsync(ctx, room, socket, "signal");
});

// ── WebSocket：自建中继兜底（Relay(Self) 路径）──────────────────────────────
app.Map("/ws/relay/{code}", async (HttpContext ctx, string code) =>
{
    if (!ctx.WebSockets.IsWebSocketRequest)
    {
        ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
        await ctx.Response.WriteAsync("websocket upgrade required");
        return;
    }

    var room = store.Find(code);
    if (room is null)
    {
        ctx.Response.StatusCode = StatusCodes.Status404NotFound;
        await ctx.Response.WriteAsync("room not found");
        return;
    }

    using var socket = await ctx.WebSockets.AcceptWebSocketAsync();
    await Signaling.RunAsync(ctx, room, socket, "relay");
});

// 单页应用：没有匹配到任何端点的 GET 请求回到 index.html（前端自己按 hash 路由）。
// 接口与 WebSocket 路径仍然返回 404，不让它们被页面吞掉。
if (hasStatic)
{
    app.MapFallback((HttpContext ctx) =>
    {
        var path = ctx.Request.Path;
        if (path.StartsWithSegments("/v1") || path.StartsWithSegments("/ws") || path == "/healthz") return Results.NotFound();
        return Results.File(Path.Combine(webRoot, "index.html"), "text/html; charset=utf-8");
    });
}

app.Run();

internal static class Api
{
    public static IResult Fail(int status, string code, string message) =>
        Results.Json(new { error = new { code, message } }, statusCode: status);

    public static async Task<JsonObject?> ReadJsonAsync(HttpContext ctx)
    {
        try
        {
            return await JsonNode.ParseAsync(ctx.Request.Body, cancellationToken: ctx.RequestAborted) as JsonObject;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public static string? Str(JsonNode? node) => node is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    public static bool Bool(JsonNode? node) => node is JsonValue value && value.TryGetValue<bool>(out var flag) && flag;

    public static int Int(JsonNode? node) => node is JsonValue value && value.TryGetValue<int>(out var number) ? number : 0;

    /// <summary>登记或刷新一个端；没有 user 字段或好友码不合法时返回 null。</summary>
    public static UserRecord? User(SocialStore social, JsonObject? user) =>
        user is null ? null : social.Touch(Str(user["id"])?.ToUpperInvariant(), Str(user["name"]), Str(user["color"]), Str(user["device"]), Str(user["avatar"]));

    /// <summary>读取一个环境变量；空串当作没设。</summary>
    public static string? Env(string name)
    {
        var value = Environment.GetEnvironmentVariable(name);
        return string.IsNullOrWhiteSpace(value) ? null : value.Trim().TrimEnd('/');
    }
}

internal static class Registry
{
    public static string Initial(string name)
    {
        var trimmed = name.Trim();
        return trimmed.Length == 0 ? "?" : char.ToUpperInvariant(trimmed[0]).ToString();
    }

    public static string Path(string? raw) => raw switch
    {
        "P2P" or "Relay(CF)" or "Relay(Self)" or "Relay(TURN)" => raw,
        _ => "None",
    };

    public static IReadOnlyList<RoomMember> PruneMembers(Room room)
    {
        var now = DateTimeOffset.UtcNow;
        foreach (var member in room.Members.Values)
        {
            if (now - member.LastSeen > RoomStore.MemberTimeout) room.Members.TryRemove(member.Id, out _);
        }

        return room.Members.Values.OrderBy(member => member.LastSeen).ToArray();
    }

    public static int Players(Room room) => PruneMembers(room).Count;

    public static int Ping(Room room)
    {
        var members = PruneMembers(room);
        var host = members.FirstOrDefault(member => member.Id == room.HostUserId);
        return host?.Rtt ?? members.Where(member => member.Rtt > 0).Select(member => member.Rtt).DefaultIfEmpty(0).Max();
    }

    public static (bool Ok, string? Reason) CanJoin(Room room, SocialStore social, string? userId)
    {
        var active = PruneMembers(room).Count(member => member.Id != userId);
        if (active >= RoomStore.MaxPeers) return (false, "ROOM_FULL");
        if (room.Locked && room.HostUserId.Length > 0 && room.HostUserId != userId)
        {
            var host = social.Find(room.HostUserId);
            if (host is null || userId is null || !host.Friends.Contains(userId)) return (false, "ROOM_LOCKED");
        }

        return (true, null);
    }

    public static object RoomJson(Room room)
    {
        var members = PruneMembers(room);
        var host = members.FirstOrDefault(member => member.Id == room.HostUserId);
        var hostPath = host?.Path ?? "None";
        var mode = members.Any(member => member.Path == "P2P") ? "p2p" : "relay";
        var tags = new List<string>();
        if (room.Voice) tags.Add("语音");
        if (room.Locked) tags.Add("仅好友");

        return new
        {
            id = room.Id,
            code = room.Code,
            name = room.Name,
            game = room.Game,
            host = host is { Name.Length: > 0 } ? host.Name : room.HostName,
            hostId = room.HostUserId,
            hostColor = host?.Color ?? room.HostColor,
            hostAvatar = host?.Avatar ?? room.HostAvatar,
            region = hostPath switch
            {
                "P2P" => "P2P 直连",
                "Relay(Self)" => "自建中继",
                "Relay(TURN)" => "TURN",
                _ => "CF 中继",
            },
            ping = Ping(room),
            players = members.Count,
            max = RoomStore.MaxPeers,
            locked = room.Locked,
            mode,
            tags,
            note = room.Note,
            voice = room.Voice,
            createdAt = room.CreatedAt.ToUnixTimeMilliseconds(),
        };
    }

    public static object MemberJson(RoomMember member) => new
    {
        id = member.Id,
        peerId = member.PeerId,
        name = member.Name,
        initial = member.Initial,
        color = member.Color,
        avatar = member.Avatar,
        device = member.Device,
        role = member.Role,
        muted = member.Muted,
        speaking = member.Speaking,
        rtt = member.Rtt,
        path = member.Path,
        lastSeen = member.LastSeen.ToUnixTimeMilliseconds(),
    };

    /// <summary>好友列表的快照：读的时候也在锁里取，避免与另一条请求的添加并发时枚举被改。</summary>
    public static string[] FriendIds(UserRecord user)
    {
        lock (user.Friends) return user.Friends.ToArray();
    }

    public static object FriendJson(UserRecord friend, RoomStore store)
    {
        var online = DateTimeOffset.UtcNow - friend.LastSeen <= SocialStore.OnlineWindow;
        var room = online && friend.RoomCode is not null ? store.Find(friend.RoomCode) : null;
        if (room is null) friend.RoomCode = null;

        return new
        {
            id = friend.Id,
            name = friend.Name,
            initial = Initial(friend.Name),
            color = friend.Color,
            avatar = friend.Avatar,
            online,
            status = room is not null ? "in-room" : online ? "online" : "offline",
            detail = room is not null ? $"{room.Name} · {room.Code}" : online ? "大厅中" : "离线",
            room = room?.Code,
            roomName = room?.Name,
            game = room?.Game,
            lastSeen = friend.LastSeen.ToUnixTimeMilliseconds(),
        };
    }
}

internal static class StunConfig
{
    // 默认都是国内实测可达的 STUN（Google 的在国内解析不了）；两端用它拿到自己的映射地址，再试着打洞直连。
    // 部署者可以用 MESH_STUN_SERVERS 覆盖（逗号分隔，例如 stun:stun.example.com:3478）。
    public static readonly object[] Servers = BuildServers();

    private static object[] BuildServers()
    {
        var raw = Environment.GetEnvironmentVariable("MESH_STUN_SERVERS");
        var list = string.IsNullOrWhiteSpace(raw)
            ? ["stun:stun.hitv.com:3478", "stun:stun.chat.bilibili.com:3478", "stun:stun.cloudflare.com:3478"]
            : raw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        return list.Select(urls => (object)new { urls }).ToArray();
    }

    // 默认不发 TURN 凭据；设置 MESH_TURN_URL / MESH_TURN_USER / MESH_TURN_PASS 后启用。
    public static readonly object[] Turn = BuildTurn();

    private static object[] BuildTurn()
    {
        var url = Environment.GetEnvironmentVariable("MESH_TURN_URL");
        if (string.IsNullOrWhiteSpace(url)) return [];
        return
        [
            new
            {
                urls = url,
                username = Environment.GetEnvironmentVariable("MESH_TURN_USER") ?? "",
                credential = Environment.GetEnvironmentVariable("MESH_TURN_PASS") ?? "",
            },
        ];
    }
}

internal static class Signaling
{
    private const int MaxPeers = 2;
    private static readonly JsonSerializerOptions JsonOpts = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    /// <summary>
    /// 新端进房间时的角色。显式带了角色（原生引擎固定 host，浏览器重连带上次的角色）就照用；否则与房间里
    /// 已有的信令端互补：先到者 host，后到者 guest。
    /// 只看信令端：同一个端的中继连接可能先于信令连接落地，它如果也算占用，先到者的信令连接会被判成 guest，
    /// 两端都是 guest 时方向密钥对不上，链路显示就绪但一帧都解不开。
    /// </summary>
    public static string NextRole(Room room, string? hinted)
    {
        if (hinted is "host" or "guest") return hinted;
        var roles = room.Peers.Values.Where(p => p.Kind == "signal").Select(p => p.Role)
            .Concat(room.HttpPeers.Values.Select(p => p.Role))
            .ToArray();
        if (roles.Length == 0) return "host";
        return roles.Contains("host") ? "guest" : "host";
    }

    public static async Task RunAsync(HttpContext ctx, Room room, WebSocket socket, string kind)
    {
        var peerId = ctx.Request.Query["peer"].FirstOrDefault() ?? Guid.NewGuid().ToString("N");
        // 同一个端号有一条信令连接和一条中继连接：必须按「类型 + 端号」做键，否则第二条会把第一条盖掉，名册里就少了这个端。
        var key = $"{kind}:{peerId}";

        // 同一个端号重连（换了网络、网络抖动之后）：旧连接已经收不到东西，却还占着房间里的名额。
        // 不先清掉的话新连接会被当成「第三个端」拒绝（room_full），对端看到的就是「等待对端」，再也连不上。
        if (room.Peers.TryRemove(key, out var stale))
        {
            try { stale.Socket.Abort(); }
            catch (Exception) { /* 已经断了 */ }
        }

        if (room.Peers.Values.Count(p => p.Kind == kind) >= MaxPeers)
        {
            await socket.CloseAsync((WebSocketCloseStatus)4001, "room_full", CancellationToken.None);
            return;
        }

        var role = NextRole(room, ctx.Request.Query["role"].FirstOrDefault());

        var peer = new Peer { PeerId = peerId, Role = role, Socket = socket, Kind = kind };
        room.Peers[key] = peer;

        await SendAsync(peer, new
        {
            t = "joined",
            room = room.Id,
            peerId,
            role,
            peers = Snapshot(room, kind),
            stun = StunConfig.Servers,
            ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
        });

        await BroadcastAsync(room, kind, new { t = "peer-joined", peerId, role, peers = Snapshot(room, kind) }, peerId);

        var buffer = new byte[64 * 1024];
        try
        {
            while (socket.State == WebSocketState.Open && !ctx.RequestAborted.IsCancellationRequested)
            {
                using var ms = new MemoryStream();
                WebSocketReceiveResult result;
                do
                {
                    result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), ctx.RequestAborted);
                    if (result.MessageType == WebSocketMessageType.Close) break;
                    ms.Write(buffer, 0, result.Count);
                } while (!result.EndOfMessage);

                if (result.MessageType == WebSocketMessageType.Close) break;

                peer.LastSeen = DateTimeOffset.UtcNow;
                var payload = ms.ToArray();

                if (kind == "relay")
                {
                    // 纯转发：服务端从不检查（已经加密的）负载。
                    await ForwardBinaryAsync(room, peer, payload, ctx.RequestAborted);
                    continue;
                }

                await HandleSignalAsync(room, peer, payload, ctx.RequestAborted);
            }
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException) { }
        finally
        {
            // 只在自己仍是当前这条连接时才离场：否则会把顶替上来的新连接一起带走，对端还会收到一条假的「对端已离开」。
            var removed = ((ICollection<KeyValuePair<string, Peer>>)room.Peers).Remove(new KeyValuePair<string, Peer>(key, peer));
            if (removed) await BroadcastAsync(room, kind, new { t = "peer-left", peerId, peers = Snapshot(room, kind) }, peerId);
            if (socket.State == WebSocketState.Open)
            {
                try { await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None); }
                catch (WebSocketException) { }
            }
        }
    }

    private static async Task HandleSignalAsync(Room room, Peer peer, byte[] payload, CancellationToken ct)
    {
        JsonObject? msg;
        try
        {
            msg = JsonNode.Parse(payload) as JsonObject;
        }
        catch (JsonException)
        {
            return;
        }

        if (msg is null || msg["t"]?.GetValue<string>() is not { } t) return;

        if (t == "ping")
        {
            await SendAsync(peer, new { t = "pong", ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), peers = Snapshot(room, "signal") });
            return;
        }

        if (t == "leave")
        {
            try { await peer.Socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "leave", ct); } catch (WebSocketException) { }
            return;
        }

        msg["from"] = peer.PeerId;
        await DeliverAsync(room, "signal", msg.ToJsonString(), peer.PeerId, msg["to"]?.GetValue<string>(), ct);
    }

    private static async Task ForwardBinaryAsync(Room room, Peer peer, byte[] payload, CancellationToken ct)
    {
        foreach (var other in room.Peers.Values)
        {
            if (other.Kind != "relay" || other.PeerId == peer.PeerId) continue;
            await SendAsync(other, payload, WebSocketMessageType.Binary, ct);
        }
    }

    public static async Task BroadcastAsync(Room room, string kind, object message, string exceptPeerId)
    {
        await DeliverAsync(room, kind, JsonSerializer.Serialize(message, JsonOpts), exceptPeerId, null, CancellationToken.None);
    }

    /// <summary>
    /// 把一条信令消息推给房间里除发送者外的每个端：WebSocket 端立即收到，HTTP 端在下一次轮询时从信箱取。
    /// </summary>
    public static async Task DeliverAsync(Room room, string kind, string text, string exceptPeerId, string? to, CancellationToken ct)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        foreach (var other in room.Peers.Values)
        {
            if (other.Kind != kind || other.PeerId == exceptPeerId) continue;
            if (to is not null && other.PeerId != to) continue;
            await SendAsync(other, bytes, WebSocketMessageType.Text, ct);
        }

        if (kind != "signal") return;

        foreach (var http in room.HttpPeers.Values)
        {
            if (http.PeerId == exceptPeerId) continue;
            if (to is not null && http.PeerId != to) continue;
            var mailbox = room.Mailbox.GetOrAdd(http.PeerId, _ => new ConcurrentQueue<JsonNode>());
            mailbox.Enqueue(JsonNode.Parse(text)!);
            while (mailbox.Count > 64) mailbox.TryDequeue(out _);
        }
    }

    private static Task SendAsync(Peer peer, object message) =>
        SendAsync(peer, Encoding.UTF8.GetBytes(JsonSerializer.Serialize(message, JsonOpts)), WebSocketMessageType.Text, CancellationToken.None);

    /// <summary>往一个端发一帧：同一个套接字上的发送串行进行，失败只记在日志里，不影响别的端。</summary>
    private static async Task SendAsync(Peer peer, byte[] payload, WebSocketMessageType type, CancellationToken ct)
    {
        if (peer.Socket.State != WebSocketState.Open) return;
        try
        {
            await peer.SendGate.WaitAsync(ct);
        }
        catch (OperationCanceledException)
        {
            return;
        }

        try
        {
            if (peer.Socket.State == WebSocketState.Open)
                await peer.Socket.SendAsync(payload, type, true, ct);
        }
        catch (WebSocketException) { }
        catch (OperationCanceledException) { }
        catch (InvalidOperationException) { }
        finally
        {
            peer.SendGate.Release();
        }
    }

    public static object[] Snapshot(Room room, string kind)
    {
        var peers = room.Peers.Values
            .Where(p => p.Kind == kind)
            .Select(p => (object)new { p.PeerId, p.Role, joinedAt = p.JoinedAt, lastSeen = p.LastSeen })
            .ToList();

        if (kind != "signal") return peers.ToArray();

        // 轮询端收不到推送，但必须出现在名册里。
        var now = DateTimeOffset.UtcNow;
        foreach (var http in room.HttpPeers.Values)
        {
            if (now - http.LastSeen > TimeSpan.FromSeconds(60))
            {
                room.HttpPeers.TryRemove(http.PeerId, out _);
                room.Mailbox.TryRemove(http.PeerId, out _);
                continue;
            }

            peers.Add(new { http.PeerId, http.Role, joinedAt = http.JoinedAt, lastSeen = http.LastSeen });
        }

        return peers.ToArray();
    }
}
