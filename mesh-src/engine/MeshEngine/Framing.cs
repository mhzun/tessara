using System.Buffers.Binary;

namespace MeshEngine.Framing;

public enum FrameKind : byte
{
    Audio = 1,
    Tunnel = 2,
    Ctrl = 3,
}

/// <summary>
/// Relay frame header: 0xAA 0x55 | type 1B | length 2B big-endian, then the payload.
/// (The spec calls it a "4B header" but the fields it lists add up to 5 bytes; we implement
/// the field list, which is what the peers agree on.)
/// </summary>
public static class RelayFrame
{
    public const byte Magic0 = 0xAA;
    public const byte Magic1 = 0x55;
    public const int HeaderSize = 5;

    public static byte[] Wrap(FrameKind kind, ReadOnlySpan<byte> payload)
    {
        if (payload.Length > ushort.MaxValue) throw new ArgumentOutOfRangeException(nameof(payload), "relay payload too large");
        var buffer = new byte[HeaderSize + payload.Length];
        buffer[0] = Magic0;
        buffer[1] = Magic1;
        buffer[2] = (byte)kind;
        buffer[3] = (byte)(payload.Length >> 8);
        buffer[4] = (byte)(payload.Length & 0xFF);
        payload.CopyTo(buffer.AsSpan(HeaderSize));
        return buffer;
    }

    public static bool TryUnwrap(ReadOnlySpan<byte> frame, out FrameKind kind, out byte[] payload)
    {
        kind = FrameKind.Ctrl;
        payload = Array.Empty<byte>();
        if (frame.Length < HeaderSize) return false;
        if (frame[0] != Magic0 || frame[1] != Magic1) return false;
        var length = (frame[3] << 8) | frame[4];
        if (frame.Length < HeaderSize + length) return false;
        kind = (FrameKind)frame[2];
        payload = frame.Slice(HeaderSize, length).ToArray();
        return true;
    }
}

/// <summary>Minimal RTP packetizer (RFC 3550) for the Opus payload.</summary>
public static class Rtp
{
    public const int HeaderSize = 12;
    public const byte PayloadTypeOpus = 111;

    public static byte[] Pack(byte payloadType, ushort sequence, uint timestamp, uint ssrc, ReadOnlySpan<byte> payload)
    {
        var buffer = new byte[HeaderSize + payload.Length];
        buffer[0] = 0x80;                       // version 2, no padding/extension/csrc
        buffer[1] = (byte)(payloadType & 0x7F);
        buffer[2] = (byte)(sequence >> 8);
        buffer[3] = (byte)sequence;
        BinaryPrimitives.WriteUInt32BigEndian(buffer.AsSpan(4, 4), timestamp);
        BinaryPrimitives.WriteUInt32BigEndian(buffer.AsSpan(8, 4), ssrc);
        payload.CopyTo(buffer.AsSpan(HeaderSize));
        return buffer;
    }

    public static bool TryUnpack(ReadOnlySpan<byte> packet, out ushort sequence, out uint timestamp, out uint ssrc, out byte[] payload)
    {
        sequence = 0;
        timestamp = 0;
        ssrc = 0;
        payload = Array.Empty<byte>();
        if (packet.Length < HeaderSize) return false;
        if ((packet[0] & 0xC0) != 0x80) return false;

        var csrcCount = packet[0] & 0x0F;
        var headerLength = HeaderSize + csrcCount * 4;
        if (packet.Length < headerLength) return false;

        sequence = BinaryPrimitives.ReadUInt16BigEndian(packet.Slice(2, 2));
        timestamp = BinaryPrimitives.ReadUInt32BigEndian(packet.Slice(4, 4));
        ssrc = BinaryPrimitives.ReadUInt32BigEndian(packet.Slice(8, 4));
        payload = packet.Slice(headerLength).ToArray();
        return true;
    }
}

public enum TunnelOp : byte
{
    Open = 1,
    Data = 2,
    Close = 3,
    OpenAck = 4,
}

/// <summary>Tunnel frame: [streamId 4B BE][op 1B][data].</summary>
public static class TunnelFrame
{
    public const int HeaderSize = 5;
    public const int MaxChunk = 16 * 1024;

    public static byte[] Pack(uint streamId, TunnelOp op, ReadOnlySpan<byte> data)
    {
        var buffer = new byte[HeaderSize + data.Length];
        BinaryPrimitives.WriteUInt32BigEndian(buffer.AsSpan(0, 4), streamId);
        buffer[4] = (byte)op;
        data.CopyTo(buffer.AsSpan(HeaderSize));
        return buffer;
    }

    public static bool TryUnpack(ReadOnlySpan<byte> payload, out uint streamId, out TunnelOp op, out byte[] data)
    {
        streamId = 0;
        op = TunnelOp.Data;
        data = Array.Empty<byte>();
        if (payload.Length < HeaderSize) return false;
        streamId = BinaryPrimitives.ReadUInt32BigEndian(payload.Slice(0, 4));
        op = (TunnelOp)payload[4];
        data = payload.Slice(HeaderSize).ToArray();
        return true;
    }
}
