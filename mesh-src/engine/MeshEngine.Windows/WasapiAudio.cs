using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using MeshEngine.Audio;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace MeshEngine.Windows;

/// <summary>
/// WASAPI capture (Windows). This project targets net8.0-windows and is intentionally NOT part of
/// the Linux server build: the headless ECS has no audio device, so the acceptance peer uses
/// SineWaveCapture + NullRenderer. The upper layers only ever see IAudioCapturer/IAudioRenderer.
/// </summary>
public sealed class WasapiAudioCapturer : IAudioCapturer
{
    private readonly MMDeviceEnumerator _enumerator = new();
    private readonly ConcurrentQueue<byte[]> _queue = new();
    private readonly SemaphoreSlim _signal = new(0);
    private NAudio.CoreAudioApi.WasapiCapture? _capture;

    public string Name => "wasapi";
    public int SampleRate { get; }
    public int Channels { get; }

    public WasapiAudioCapturer(int sampleRate = 48000, int channels = 2)
    {
        SampleRate = sampleRate;
        Channels = channels;
    }

    public Task StartAsync(CancellationToken ct)
    {
        var device = _enumerator.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Communications);
        _capture = new NAudio.CoreAudioApi.WasapiCapture(device, false, 20)
        {
            WaveFormat = new WaveFormat(SampleRate, 16, Channels),
        };

        _capture.DataAvailable += (_, e) =>
        {
            if (e.BytesRecorded <= 0) return;
            _queue.Enqueue(e.Buffer.AsSpan(0, e.BytesRecorded).ToArray());
            _signal.Release();
        };

        _capture.StartRecording();
        return Task.CompletedTask;
    }

    public async Task<int> ReadAsync(short[] buffer, CancellationToken ct)
    {
        var needed = buffer.Length * 2;
        var scratch = new byte[needed];
        var filled = 0;

        while (filled < needed)
        {
            if (_queue.TryDequeue(out var chunk))
            {
                var take = Math.Min(chunk.Length, needed - filled);
                Buffer.BlockCopy(chunk, 0, scratch, filled, take);
                filled += take;
                if (take < chunk.Length) _queue.Enqueue(chunk.AsSpan(take).ToArray());
            }
            else
            {
                await _signal.WaitAsync(TimeSpan.FromMilliseconds(50), ct);
            }
        }

        scratch.AsSpan(0, needed).CopyTo(MemoryMarshal.AsBytes(buffer.AsSpan()));
        return buffer.Length / Channels;
    }

    public Task StopAsync()
    {
        try { _capture?.StopRecording(); } catch (Exception) { }
        _capture?.Dispose();
        _capture = null;
        return Task.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        _enumerator.Dispose();
        _signal.Dispose();
    }
}

/// <summary>WASAPI playback (Windows).</summary>
public sealed class WasapiAudioRenderer : IAudioRenderer
{
    private readonly MMDeviceEnumerator _enumerator = new();
    private WasapiOut? _output;
    private BufferedWaveProvider? _provider;

    public string Name => "wasapi";
    public int SampleRate { get; }
    public int Channels { get; }

    public WasapiAudioRenderer(int sampleRate = 48000, int channels = 2)
    {
        SampleRate = sampleRate;
        Channels = channels;
    }

    public Task StartAsync(CancellationToken ct)
    {
        var device = _enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Communications);
        _output = new WasapiOut(device, AudioClientShareMode.Shared, false, 20);
        _provider = new BufferedWaveProvider(new WaveFormat(SampleRate, 16, Channels))
        {
            DiscardOnBufferOverflow = true,
        };
        _output.Init(_provider);
        _output.Play();
        return Task.CompletedTask;
    }

    public Task WriteAsync(short[] pcm, int samplesPerChannel, CancellationToken ct)
    {
        if (_provider is null) return Task.CompletedTask;
        var bytes = MemoryMarshal.AsBytes(pcm.AsSpan(0, samplesPerChannel * Channels)).ToArray();
        _provider.AddSamples(bytes, 0, bytes.Length);
        return Task.CompletedTask;
    }

    public Task StopAsync()
    {
        try { _output?.Stop(); } catch (Exception) { }
        _output?.Dispose();
        _output = null;
        _provider = null;
        return Task.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        _enumerator.Dispose();
    }
}
