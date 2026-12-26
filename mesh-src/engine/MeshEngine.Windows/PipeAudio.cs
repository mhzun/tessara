using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using MeshEngine.Audio;

namespace MeshEngine.Windows;

/// <summary>
/// Full-duplex audio through a helper process. The renderer writes s16le PCM to the helper's
/// stdin, the capturer reads processed s16le PCM from its stdout. The helper owns the sound card
/// and the signal processing (WebRTC APM or DeepFilterNet3), which is what makes those two
/// libraries usable from the engine without porting either of them to native code.
/// </summary>
public sealed class DuplexPipeAudio : IAudioCapturer, IAudioRenderer
{
    private readonly string _python;
    private readonly string _script;
    private readonly string[] _arguments;
    private readonly ConcurrentQueue<byte[]> _queue = new();
    private readonly SemaphoreSlim _signal = new(0);
    private readonly object _gate = new();
    private Process? _process;
    private Task? _reader;

    public string Name { get; }
    public int SampleRate { get; }
    public int Channels { get; }

    public DuplexPipeAudio(string name, string python, string script, string[] arguments, int sampleRate = 48000, int channels = 2)
    {
        Name = name;
        _python = python;
        _script = script;
        _arguments = arguments;
        SampleRate = sampleRate;
        Channels = channels;
    }

    public Task StartAsync(CancellationToken ct)
    {
        lock (_gate)
        {
            if (_process is not null) return Task.CompletedTask;

            var info = new ProcessStartInfo(_python)
            {
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
            };
            info.ArgumentList.Add(_script);
            foreach (var argument in _arguments) info.ArgumentList.Add(argument);

            _process = Process.Start(info) ?? throw new InvalidOperationException($"cannot start {_python}");
            _process.ErrorDataReceived += (_, e) =>
            {
                if (!string.IsNullOrWhiteSpace(e.Data)) Console.Error.WriteLine($"[{Name}] {e.Data}");
            };
            _process.BeginErrorReadLine();
            _reader = Task.Run(ReadLoopAsync, CancellationToken.None);
        }

        return Task.CompletedTask;
    }

    private async Task ReadLoopAsync()
    {
        var process = _process;
        if (process is null) return;

        var block = new byte[SampleRate / 100 * Channels * 2];   // 10 ms
        var stream = process.StandardOutput.BaseStream;
        try
        {
            while (true)
            {
                var read = 0;
                while (read < block.Length)
                {
                    var n = await stream.ReadAsync(block.AsMemory(read));
                    if (n <= 0) return;
                    read += n;
                }

                _queue.Enqueue(block.ToArray());
                _signal.Release();
            }
        }
        catch (Exception)
        {
            // the process is gone; ReadAsync reports it
        }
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
                continue;
            }

            if (_process is null || _process.HasExited) throw new InvalidOperationException($"{Name}: audio helper is not running");
            await _signal.WaitAsync(TimeSpan.FromMilliseconds(50), ct);
        }

        scratch.AsSpan(0, needed).CopyTo(MemoryMarshal.AsBytes(buffer.AsSpan()));
        return buffer.Length / Channels;
    }

    public async Task WriteAsync(short[] pcm, int samplesPerChannel, CancellationToken ct)
    {
        var process = _process;
        if (process is null || process.HasExited) return;
        var bytes = MemoryMarshal.AsBytes(pcm.AsSpan(0, samplesPerChannel * Channels)).ToArray();
        try
        {
            await process.StandardInput.BaseStream.WriteAsync(bytes.AsMemory(), ct);
            await process.StandardInput.BaseStream.FlushAsync(ct);
        }
        catch (Exception)
        {
            // the helper closed its input; the next read reports the exit
        }
    }

    public Task StopAsync()
    {
        lock (_gate)
        {
            if (_process is null) return Task.CompletedTask;
            try
            {
                _process.StandardInput.Close();
                if (!_process.WaitForExit(500)) _process.Kill(true);
            }
            catch (Exception) { }

            _process.Dispose();
            _process = null;
        }

        return Task.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        if (_reader is not null)
        {
            try { await _reader; } catch (Exception) { }
        }

        _signal.Dispose();
    }
}

/// <summary>Capture/render pairs for the Windows voice profiles.</summary>
public static class WindowsAudio
{
    /// <summary>
    /// "wasapi"  — NAudio, no processing beyond what the driver does.
    /// "apm"     — WebRTC audio processing module (AEC + NS + AGC) in a Python helper.
    /// "dfn"     — DeepFilterNet3 neural noise suppression in a Python helper.
    /// </summary>
    public static (IAudioCapturer Capture, IAudioRenderer Renderer) Create(
        string mode,
        string? python = null,
        string? toolsDirectory = null,
        int sampleRate = 48000,
        int channels = 2)
    {
        switch (mode.ToLowerInvariant())
        {
            case "wasapi":
                return (new WasapiAudioCapturer(sampleRate, channels), new WasapiAudioRenderer(sampleRate, channels));
            case "apm":
            case "dfn":
            {
                var directory = toolsDirectory
                                ?? Environment.GetEnvironmentVariable("MESH_AUDIO_TOOLS")
                                ?? LocateTools();
                var script = Path.Combine(directory, mode == "apm" ? "apm_duplex.py" : "dfn_duplex.py");
                if (!File.Exists(script)) throw new FileNotFoundException($"audio helper not found: {script}");
                var duplex = new DuplexPipeAudio(
                    mode,
                    python ?? Environment.GetEnvironmentVariable("MESH_AUDIO_PYTHON") ?? "python",
                    script,
                    ["--pipe", "--rate", sampleRate.ToString()],
                    sampleRate,
                    channels);
                return (duplex, duplex);
            }
            default:
                throw new ArgumentException($"unknown audio mode: {mode}", nameof(mode));
        }
    }

    private static string LocateTools()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        for (var i = 0; i < 6 && directory is not null; i++, directory = directory.Parent)
        {
            var candidate = Path.Combine(directory.FullName, "tools", "win-audio");
            if (Directory.Exists(candidate)) return candidate;
        }

        throw new DirectoryNotFoundException("tools/win-audio not found; pass --audio-tools or set MESH_AUDIO_TOOLS");
    }
}
