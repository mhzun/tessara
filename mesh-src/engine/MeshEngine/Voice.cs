using MeshEngine.Audio;
using MeshEngine.Framing;
using MeshEngine.Transport;

namespace MeshEngine.Voice;

public sealed record VoiceStats(long Sent, long Received, long Decoded, long Lost, double JitterMs, double TargetMs);

/// <summary>
/// Reordering buffer with an adaptive target delay (60 ms baseline, grows with the measured
/// jitter, clamped to 30..200 ms). Late packets are dropped, gaps are reported to the caller so
/// it can run PLC.
/// </summary>
public sealed class JitterBuffer
{
    private readonly List<Packet> _packets = new();
    private readonly object _gate = new();
    private ushort _expected;
    private bool _started;
    private double _targetMs = 60;
    private double _jitterMs;
    private double _lastArrivalMs;
    private double _lastTimestampMs;

    private readonly record struct Packet(ushort Sequence, byte[] Payload, double ArrivalMs, double TimestampMs);

    public double TargetMs { get { lock (_gate) return _targetMs; } }
    public double JitterMs { get { lock (_gate) return _jitterMs; } }
    public int Depth { get { lock (_gate) return _packets.Count; } }

    public void Push(ushort sequence, byte[] payload, double arrivalMs, double timestampMs)
    {
        lock (_gate)
        {
            if (!_started)
            {
                _started = true;
                _expected = sequence;
            }

            foreach (var packet in _packets)
            {
                if (packet.Sequence == sequence) return; // duplicate (e.g. both paths delivered)
            }

            _packets.Add(new Packet(sequence, payload, arrivalMs, timestampMs));

            if (_lastArrivalMs > 0)
            {
                var transit = arrivalMs - _lastArrivalMs;
                var expected = timestampMs - _lastTimestampMs;
                var delta = Math.Abs(transit - expected);
                _jitterMs += (delta - _jitterMs) / 16.0;
                _targetMs = Math.Clamp(60 + (2 * _jitterMs), 30, 200);
            }

            _lastArrivalMs = arrivalMs;
            _lastTimestampMs = timestampMs;
        }
    }

    public bool TryPop(double nowMs, out ushort sequence, out byte[] payload, out bool lost)
    {
        lock (_gate)
        {
            sequence = _expected;
            payload = Array.Empty<byte>();
            lost = false;

            while (_packets.Count > 0)
            {
                var head = _packets[0];
                for (var i = 1; i < _packets.Count; i++)
                {
                    if (IsBefore(_packets[i].Sequence, head.Sequence)) head = _packets[i];
                }

                // A packet older than the expected sequence arrived too late. Popping it would
                // rewind _expected and make the following in-order packets look like a gap.
                if (IsBefore(head.Sequence, _expected))
                {
                    _packets.Remove(head);
                    continue;
                }

                var waited = nowMs - head.ArrivalMs;
                if (waited < _targetMs && _packets.Count < 3) return false;

                _packets.Remove(head);
                sequence = head.Sequence;
                payload = head.Payload;

                var gap = (ushort)(head.Sequence - _expected);
                lost = gap != 0 && gap < 32768;
                _expected = (ushort)(head.Sequence + 1);
                return true;
            }

            return false;
        }
    }

    private static bool IsBefore(ushort a, ushort b)
    {
        var diff = (ushort)(b - a);
        return diff != 0 && diff < 32768;
    }
}

/// <summary>
/// Capture -> IAudioCodec -> RTP -> sealed frame -> transport, and back again.
/// The upper layers only ever see IAudioCodec; the transport is irrelevant here.
/// </summary>
public sealed class VoiceSession : IAsyncDisposable
{
    private readonly MeshLink _link;
    private readonly IAudioCodec _codec;
    private readonly IAudioCapturer _capture;
    private readonly IAudioRenderer _renderer;
    private readonly JitterBuffer _jitter = new();
    private readonly uint _ssrc = (uint)Random.Shared.Next(int.MinValue, int.MaxValue);
    private ushort _sequence;
    private uint _timestamp;
    private long _sent;
    private long _received;
    private long _decoded;
    private long _lost;

    public VoiceSession(MeshLink link, IAudioCodec codec, IAudioCapturer capture, IAudioRenderer renderer)
    {
        _link = link;
        _codec = codec;
        _capture = capture;
        _renderer = renderer;
    }

    public VoiceStats Stats => new(
        Interlocked.Read(ref _sent),
        Interlocked.Read(ref _received),
        Interlocked.Read(ref _decoded),
        Interlocked.Read(ref _lost),
        _jitter.JitterMs,
        _jitter.TargetMs);

    public void OnAudioFrame(byte[] body)
    {
        if (!Rtp.TryUnpack(body, out var sequence, out var timestamp, out _, out var payload)) return;
        Interlocked.Increment(ref _received);
        _jitter.Push(sequence, payload, NowMs(), timestamp * 1000.0 / _codec.SampleRate);
    }

    public async Task SendFramesAsync(int frames, int intervalMs, CancellationToken ct)
    {
        var pcm = new short[_codec.FrameSamples * _codec.Channels];
        var encoded = new byte[4096];
        await _capture.StartAsync(ct);
        // 按绝对时间点发包：间隔是「每帧的总周期」，不是「每帧之后额外等多久」，
        // 否则编码与发送的耗时会叠加上去，合成采集时实际帧率会明显低于实时。
        var startedAt = Environment.TickCount64;
        try
        {
            for (var i = 0; i < frames && !ct.IsCancellationRequested; i++)
            {
                await _capture.ReadAsync(pcm, ct);
                var length = _codec.Encode(pcm, encoded);
                var packet = Rtp.Pack(Rtp.PayloadTypeOpus, _sequence, _timestamp, _ssrc, encoded.AsSpan(0, length));
                await _link.SendAsync(FrameKind.Audio, packet, ct);
                _sequence++;
                _timestamp += (uint)_codec.FrameSamples;
                Interlocked.Increment(ref _sent);
                if (intervalMs > 0)
                {
                    var wait = startedAt + (long)(i + 1) * intervalMs - Environment.TickCount64;
                    if (wait > 0) await Task.Delay((int)wait, ct);
                }
            }
        }
        finally
        {
            await _capture.StopAsync();
        }
    }

    /// <summary>Pops the jitter buffer, decodes and renders. Runs until cancelled.</summary>
    public async Task DrainAsync(CancellationToken ct)
    {
        var pcm = new short[_codec.FrameSamples * _codec.Channels];
        await _renderer.StartAsync(ct);
        try
        {
            while (!ct.IsCancellationRequested)
            {
                if (_jitter.TryPop(NowMs(), out _, out var payload, out var lost))
                {
                    if (lost) Interlocked.Increment(ref _lost);
                    if (payload.Length == 0) continue;
                    var samples = _codec.Decode(payload, pcm);
                    if (samples > 0)
                    {
                        Interlocked.Increment(ref _decoded);
                        await _renderer.WriteAsync(pcm, samples, ct);
                    }
                }
                else
                {
                    await Task.Delay(5, ct);
                }
            }
        }
        catch (OperationCanceledException)
        {
            // normal shutdown
        }
        finally
        {
            await _renderer.StopAsync();
        }
    }

    private static double NowMs() => (double)System.Diagnostics.Stopwatch.GetTimestamp() * 1000 / System.Diagnostics.Stopwatch.Frequency;

    public async ValueTask DisposeAsync()
    {
        await _capture.DisposeAsync();
        await _renderer.DisposeAsync();
        (_codec as IDisposable)?.Dispose();
    }
}
