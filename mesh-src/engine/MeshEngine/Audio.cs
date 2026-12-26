using System.Diagnostics;
using System.Runtime.InteropServices;
using Concentus;
using Concentus.Enums;

namespace MeshEngine.Audio;

/// <summary>
/// The only codec surface the upper layers see. Everything above this interface is
/// transport-agnostic: capture -> IAudioCodec -> RTP -> DTLS-SRTP-ish sealed frame -> transport.
/// </summary>
public interface IAudioCodec
{
    string Name { get; }
    int SampleRate { get; }
    int Channels { get; }
    int FrameSamples { get; }      // samples per channel in one frame
    int FrameMilliseconds { get; }
    int Bitrate { get; }
    int Encode(ReadOnlySpan<short> pcm, Span<byte> output);
    int Decode(ReadOnlySpan<byte> payload, Span<short> pcm);
}

/// <summary>Opus 48 kHz / 2 ch / 20 ms / 32 kbps (pure managed Concentus implementation).</summary>
public sealed class OpusCodec : IAudioCodec, IDisposable
{
    private readonly IOpusEncoder _encoder;
    private readonly IOpusDecoder _decoder;
    private readonly object _encodeLock = new();
    private readonly object _decodeLock = new();

    public string Name => "opus";
    public int SampleRate { get; }
    public int Channels { get; }
    public int FrameSamples { get; }
    public int FrameMilliseconds => FrameSamples * 1000 / SampleRate;
    public int Bitrate { get; }

    public OpusCodec(int sampleRate = 48000, int channels = 2, int frameMs = 20, int bitrate = 32000)
    {
        SampleRate = sampleRate;
        Channels = channels;
        Bitrate = bitrate;
        FrameSamples = sampleRate * frameMs / 1000;

        _encoder = CreateEncoder(sampleRate, channels, bitrate);
        _decoder = OpusCodecFactory.CreateDecoder(sampleRate, channels, null);
    }

    private static IOpusEncoder CreateEncoder(int sampleRate, int channels, int bitrate)
    {
        IOpusEncoder encoder;
        try
        {
            encoder = OpusCodecFactory.CreateEncoder(sampleRate, channels, OpusApplication.OPUS_APPLICATION_VOIP, null);
        }
        catch (Exception)
        {
#pragma warning disable CS0618 // managed fallback, the factory is the supported entry point
            encoder = new Concentus.Structs.OpusEncoder(sampleRate, channels, OpusApplication.OPUS_APPLICATION_VOIP);
#pragma warning restore CS0618
        }

        encoder.Bitrate = bitrate;
        encoder.Complexity = 5;
        encoder.SignalType = OpusSignal.OPUS_SIGNAL_VOICE;
        encoder.UseInbandFEC = true;
        encoder.PacketLossPercent = 5;
        return encoder;
    }

    public int Encode(ReadOnlySpan<short> pcm, Span<byte> output)
    {
        lock (_encodeLock)
        {
            return _encoder.Encode(pcm, FrameSamples, output, output.Length);
        }
    }

    public int Decode(ReadOnlySpan<byte> payload, Span<short> pcm)
    {
        lock (_decodeLock)
        {
            return _decoder.Decode(payload, pcm, FrameSamples, false);
        }
    }

    public void Dispose()
    {
        (_encoder as IDisposable)?.Dispose();
        (_decoder as IDisposable)?.Dispose();
    }
}

public interface IAudioCapturer : IAsyncDisposable
{
    string Name { get; }
    int SampleRate { get; }
    int Channels { get; }
    Task StartAsync(CancellationToken ct);
    /// <summary>Reads interleaved PCM into <paramref name="buffer"/>; returns samples per channel.</summary>
    Task<int> ReadAsync(short[] buffer, CancellationToken ct);
    Task StopAsync();
}

public interface IAudioRenderer : IAsyncDisposable
{
    string Name { get; }
    Task StartAsync(CancellationToken ct);
    Task WriteAsync(short[] pcm, int samplesPerChannel, CancellationToken ct);
    Task StopAsync();
}

/// <summary>
/// Deterministic synthetic source (440 Hz sine). Used by the headless acceptance peer, which has
/// no sound card, and by unit tests. It exercises exactly the same path as a real capture device.
/// </summary>
public sealed class SineWaveCapture : IAudioCapturer
{
    private double _phase;
    private readonly double _frequency;

    public string Name => "synthetic-sine";
    public int SampleRate { get; }
    public int Channels { get; }

    public SineWaveCapture(int sampleRate = 48000, int channels = 2, double frequency = 440.0)
    {
        SampleRate = sampleRate;
        Channels = channels;
        _frequency = frequency;
    }

    public Task StartAsync(CancellationToken ct) => Task.CompletedTask;

    public Task<int> ReadAsync(short[] buffer, CancellationToken ct)
    {
        var samplesPerChannel = buffer.Length / Channels;
        for (var i = 0; i < samplesPerChannel; i++)
        {
            var value = (short)(Math.Sin(_phase) * 12000);
            _phase += 2 * Math.PI * _frequency / SampleRate;
            if (_phase > 2 * Math.PI) _phase -= 2 * Math.PI;
            for (var c = 0; c < Channels; c++) buffer[i * Channels + c] = value;
        }

        return Task.FromResult(samplesPerChannel);
    }

    public Task StopAsync() => Task.CompletedTask;
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

/// <summary>Counts rendered samples; used when no audio device exists (headless server).</summary>
public sealed class NullRenderer : IAudioRenderer
{
    private long _samples;

    public string Name => "null";
    public long Samples => Interlocked.Read(ref _samples);

    public Task StartAsync(CancellationToken ct) => Task.CompletedTask;

    public Task WriteAsync(short[] pcm, int samplesPerChannel, CancellationToken ct)
    {
        Interlocked.Add(ref _samples, (long)samplesPerChannel * 2);
        return Task.CompletedTask;
    }

    public Task StopAsync() => Task.CompletedTask;
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

/// <summary>PulseAudio capture through the `parec` helper (Linux desktop/server with PulseAudio).</summary>
public sealed class PulseAudioCapture : IAudioCapturer
{
    private Process? _process;

    public string Name => "pulseaudio";
    public int SampleRate { get; }
    public int Channels { get; }

    public PulseAudioCapture(int sampleRate = 48000, int channels = 2)
    {
        SampleRate = sampleRate;
        Channels = channels;
    }

    public Task StartAsync(CancellationToken ct)
    {
        var psi = new ProcessStartInfo("parec")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        psi.ArgumentList.Add("--format=s16le");
        psi.ArgumentList.Add($"--rate={SampleRate}");
        psi.ArgumentList.Add($"--channels={Channels}");
        psi.ArgumentList.Add("--latency-msec=20");
        _process = Process.Start(psi) ?? throw new InvalidOperationException("parec is not available");
        return Task.CompletedTask;
    }

    public async Task<int> ReadAsync(short[] buffer, CancellationToken ct)
    {
        if (_process is null) throw new InvalidOperationException("capturer not started");
        var bytes = new byte[buffer.Length * 2];
        var stream = _process.StandardOutput.BaseStream;
        var read = 0;
        while (read < bytes.Length)
        {
            var n = await stream.ReadAsync(bytes.AsMemory(read), ct);
            if (n <= 0) break;
            read += n;
        }

        var samples = read / 2;
        bytes.AsSpan(0, samples * 2).CopyTo(MemoryMarshal.AsBytes(buffer.AsSpan()));
        return samples / Channels;
    }

    public Task StopAsync()
    {
        try { _process?.Kill(true); } catch (InvalidOperationException) { }
        _process?.Dispose();
        _process = null;
        return Task.CompletedTask;
    }

    public async ValueTask DisposeAsync() => await StopAsync();
}

/// <summary>PulseAudio playback through the `pacat` helper.</summary>
public sealed class PulseAudioRenderer : IAudioRenderer
{
    private Process? _process;

    public string Name => "pulseaudio";
    public int SampleRate { get; }
    public int Channels { get; }

    public PulseAudioRenderer(int sampleRate = 48000, int channels = 2)
    {
        SampleRate = sampleRate;
        Channels = channels;
    }

    public Task StartAsync(CancellationToken ct)
    {
        var psi = new ProcessStartInfo("pacat")
        {
            RedirectStandardInput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        psi.ArgumentList.Add("--format=s16le");
        psi.ArgumentList.Add($"--rate={SampleRate}");
        psi.ArgumentList.Add($"--channels={Channels}");
        _process = Process.Start(psi) ?? throw new InvalidOperationException("pacat is not available");
        return Task.CompletedTask;
    }

    public async Task WriteAsync(short[] pcm, int samplesPerChannel, CancellationToken ct)
    {
        if (_process is null) return;
        var bytes = MemoryMarshal.AsBytes(pcm.AsSpan(0, samplesPerChannel * Channels)).ToArray();
        await _process.StandardInput.BaseStream.WriteAsync(bytes, ct);
        await _process.StandardInput.BaseStream.FlushAsync(ct);
    }

    public Task StopAsync()
    {
        try { _process?.StandardInput.Close(); } catch (Exception) { }
        try { _process?.Kill(true); } catch (InvalidOperationException) { }
        _process?.Dispose();
        _process = null;
        return Task.CompletedTask;
    }

    public async ValueTask DisposeAsync() => await StopAsync();
}
