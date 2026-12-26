using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace MeshSignal;

/// <summary>
/// 内存里的房间表。不落盘：进程在，房间就在。
/// 房间码是 4 段 × 4 位 base32。前两段是公开房间号，可以交给中继/Worker；后两段是秘密半段，
/// 只在端上参与 HKDF salt，永不转发给 Worker。
/// </summary>
public sealed class RoomStore
{
    public const string Alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    public const int Segments = 4;
    public const int SegmentLength = 4;
    public const int MaxPeers = 2;

    /// <summary>成员多久没有心跳就视为离线。</summary>
    public static readonly TimeSpan MemberTimeout = TimeSpan.FromSeconds(45);
    /// <summary>房间多久没有活动就回收。</summary>
    public static readonly TimeSpan RoomLifetime = TimeSpan.FromHours(24);

    private readonly ConcurrentDictionary<string, Room> _rooms = new(StringComparer.Ordinal);

    public Room Create()
    {
        var code = GenerateCode();
        var room = new Room { Code = code, Id = PublicId(code) };
        _rooms[room.Id] = room;
        return room;
    }

    public Room? Find(string? code)
    {
        var normalized = Normalize(code);
        if (normalized is null) return null;
        var id = PublicId(normalized);
        return _rooms.TryGetValue(id, out var room) ? room : null;
    }

    public IReadOnlyList<Room> All() => _rooms.Values.ToArray();

    /// <summary>清掉过期成员与过期房间，返回仍在活动的房间。</summary>
    public IReadOnlyList<Room> Prune()
    {
        var now = DateTimeOffset.UtcNow;
        var active = new List<Room>();
        foreach (var room in _rooms.Values)
        {
            foreach (var member in room.Members.Values)
            {
                if (now - member.LastSeen > MemberTimeout) room.Members.TryRemove(member.Id, out _);
            }

            if (now - room.LastActive > RoomLifetime)
            {
                _rooms.TryRemove(room.Id, out _);
                continue;
            }

            if (!room.Members.IsEmpty) active.Add(room);
        }

        return active;
    }

    public static string? Normalize(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var chars = raw.ToUpperInvariant().Where(char.IsLetterOrDigit).ToArray();
        if (chars.Length != Segments * SegmentLength) return null;
        foreach (var c in chars)
        {
            if (!Alphabet.Contains(c)) return null;
        }
        return string.Join('-', Enumerable.Range(0, Segments).Select(i => new string(chars, i * SegmentLength, SegmentLength)));
    }

    public static string PublicId(string code)
    {
        var parts = code.Split('-');
        return $"{parts[0]}-{parts[1]}";
    }

    private static string GenerateCode()
    {
        var bytes = RandomNumberGenerator.GetBytes(Segments * SegmentLength);
        var chars = new char[bytes.Length];
        for (var i = 0; i < bytes.Length; i++) chars[i] = Alphabet[bytes[i] % Alphabet.Length];
        return string.Join('-', Enumerable.Range(0, Segments).Select(i => new string(chars, i * SegmentLength, SegmentLength)));
    }
}

public sealed class Room
{
    public required string Code { get; init; }
    public required string Id { get; init; }
    public DateTimeOffset CreatedAt { get; init; } = DateTimeOffset.UtcNow;
    public ConcurrentDictionary<string, Peer> Peers { get; } = new(StringComparer.Ordinal);

    /// <summary>用 HTTP 轮询而不是 WebSocket 的端。</summary>
    public ConcurrentDictionary<string, HttpPeer> HttpPeers { get; } = new(StringComparer.Ordinal);

    /// <summary>给 HTTP 端排队、等它下次轮询取走的消息。</summary>
    public ConcurrentDictionary<string, ConcurrentQueue<JsonNode>> Mailbox { get; } = new(StringComparer.Ordinal);

    // ── 注册表（大厅列表与房间页用）──────────────────────────────────────
    public string Name { get; set; } = "房间";
    public string? Game { get; set; }
    public string? Note { get; set; }
    /// <summary>仅好友可加入。</summary>
    public bool Locked { get; set; }
    public bool Voice { get; set; } = true;
    public string HostUserId { get; set; } = "";
    public string HostName { get; set; } = "";
    public string HostColor { get; set; } = "#7c9cff";
    public string? HostAvatar { get; set; }
    public DateTimeOffset LastActive { get; set; } = DateTimeOffset.UtcNow;
    public ConcurrentDictionary<string, RoomMember> Members { get; } = new(StringComparer.Ordinal);
}

public sealed class RoomMember
{
    /// <summary>浏览器端是好友码；引擎端没有好友码，用 "peer:&lt;peerId&gt;"。</summary>
    public required string Id { get; init; }
    public required string PeerId { get; init; }
    public string Name { get; set; } = "";
    public string Initial { get; set; } = "";
    public string Color { get; set; } = "#8b7bff";
    public string? Avatar { get; set; }
    public string Device { get; set; } = "";
    public string Role { get; set; } = "guest";
    public bool Muted { get; set; }
    public bool Speaking { get; set; }
    public int Rtt { get; set; }
    public string Path { get; set; } = "None";
    public DateTimeOffset LastSeen { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class HttpPeer
{
    public required string PeerId { get; init; }
    public required string Role { get; init; }
    public DateTimeOffset JoinedAt { get; init; } = DateTimeOffset.UtcNow;
    public DateTimeOffset LastSeen { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class Peer
{
    public required string PeerId { get; init; }
    public required string Role { get; set; }
    public required WebSocket Socket { get; init; }
    public required string Kind { get; init; }
    public DateTimeOffset JoinedAt { get; init; } = DateTimeOffset.UtcNow;
    public DateTimeOffset LastSeen { get; set; } = DateTimeOffset.UtcNow;

    /// <summary>
    /// 同一个套接字上同一时刻只允许一个发送：中继转发、对端进出房间的通告与心跳应答可能撞在一起，
    /// 并发的 SendAsync 会抛 InvalidOperationException，把这条连接带下线。
    /// </summary>
    public SemaphoreSlim SendGate { get; } = new(1, 1);
}
