using System.Collections.Concurrent;

namespace MeshSignal;

/// <summary>
/// 轻量的「社交」表：谁在线、谁是好友、谁邀请了谁。没有账号也没有鉴权：
/// 身份是端上随机生成的 8 位好友码，只为联机时互相认人，进程重启即清空。
/// </summary>
public sealed class SocialStore
{
    public static readonly TimeSpan OnlineWindow = TimeSpan.FromSeconds(60);

    private readonly ConcurrentDictionary<string, UserRecord> _users = new(StringComparer.Ordinal);

    public static bool IsValidId(string? id) =>
        id is { Length: 8 } && id.All(c => RoomStore.Alphabet.Contains(c));

    /// <summary>登记或刷新一个端；好友码不合法时返回 null。</summary>
    public UserRecord? Touch(string? id, string? name, string? color, string? device, string? avatar = null)
    {
        if (id is null || !IsValidId(id)) return null;
        var user = _users.GetOrAdd(id, key => new UserRecord { Id = key });
        user.Name = Text(name, 16) ?? user.Name;
        user.Color = Color(color) ?? user.Color;
        user.Device = Text(device, 40) ?? user.Device;
        user.Avatar = Avatar(avatar) ?? user.Avatar;
        user.LastSeen = DateTimeOffset.UtcNow;
        return user;
    }

    public UserRecord? Find(string? id) => id is not null && _users.TryGetValue(id, out var user) ? user : null;

    public int OnlineCount()
    {
        var now = DateTimeOffset.UtcNow;
        return _users.Values.Count(user => now - user.LastSeen <= OnlineWindow);
    }

    public void Prune()
    {
        var now = DateTimeOffset.UtcNow;
        foreach (var user in _users.Values)
        {
            if (now - user.LastSeen > TimeSpan.FromDays(7)) _users.TryRemove(user.Id, out _);
        }
    }

    public static string? Text(string? raw, int max)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var trimmed = raw.Trim();
        return trimmed.Length <= max ? trimmed : trimmed[..max];
    }

    public static string? Color(string? raw) =>
        raw is { Length: 7 } && raw[0] == '#' && raw[1..].All(Uri.IsHexDigit) ? raw : null;

    /// <summary>自定义头像：只收图片 data URL，且不超过 24 KB（心跳与房间列表都会带着它）。</summary>
    public static string? Avatar(string? raw) =>
        raw is { Length: > 11 and <= 24 * 1024 } && raw.StartsWith("data:image/", StringComparison.Ordinal) ? raw : null;
}

public sealed class UserRecord
{
    public required string Id { get; init; }
    public string Name { get; set; } = "";
    public string Color { get; set; } = "#7c9cff";
    public string Device { get; set; } = "";
    /// <summary>自定义头像（图片 data URL）；大厅的房间列表与好友列表会显示它。</summary>
    public string? Avatar { get; set; }
    public DateTimeOffset LastSeen { get; set; } = DateTimeOffset.UtcNow;
    /// <summary>当前所在房间的完整房间码（不在房间时为 null）。</summary>
    public string? RoomCode { get; set; }
    public HashSet<string> Friends { get; } = new(StringComparer.Ordinal);
    public ConcurrentQueue<Invite> Invites { get; } = new();
    public ConcurrentQueue<JoinRequest> Requests { get; } = new();
}

public sealed class Invite
{
    public required string Id { get; init; }
    public required string From { get; init; }
    public required string FromName { get; init; }
    public required string FromColor { get; init; }
    public string? FromAvatar { get; init; }
    public required string Room { get; init; }
    public required string RoomName { get; init; }
    public string? Game { get; init; }
    public long At { get; init; } = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
}

public sealed class JoinRequest
{
    public required string Id { get; init; }
    public required string From { get; init; }
    public required string FromName { get; init; }
    public required string FromColor { get; init; }
    public string? FromAvatar { get; init; }
    public required string Room { get; init; }
    public required string RoomName { get; init; }
    public long At { get; init; } = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
}
