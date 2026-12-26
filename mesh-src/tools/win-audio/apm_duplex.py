#!/usr/bin/env python3
"""WebRTC audio processing module (AEC + NS + AGC) on a live microphone.

Engine sidecar (--pipe):
    stdin  : s16le 48 kHz stereo PCM to play. It is the far end and the AEC reference.
    stdout : s16le 48 kHz stereo PCM of the processed microphone, the near end.

Standalone:
    python apm_duplex.py --monitor     hear the cleaned microphone
    python apm_duplex.py --selftest    synthetic echo + noise check, no sound card needed

The APM only accepts 10 ms frames, so everything is processed in 480-sample blocks at 48 kHz.
"""

import argparse
import json
import queue
import sys
import threading
import time

import numpy as np

DEFAULT_RATE = 48000


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


class Apm:
    """Thin wrapper around the WebRTC APM: mono, 10 ms blocks."""

    def __init__(self, rate: int, aec: bool, ns_level: int, agc: bool) -> None:
        from aec_audio_processing import AudioProcessor

        self.rate = rate
        self.block = rate // 100
        self.processor = AudioProcessor(
            enable_aec=aec, enable_ns=True, ns_level=ns_level, enable_agc=agc, enable_vad=False
        )
        self.processor.set_stream_format(rate, 1)
        self.processor.set_reverse_stream_format(rate, 1)

    def set_delay(self, delay_ms: int) -> None:
        self.processor.set_stream_delay(max(0, min(delay_ms, 500)))

    def process(self, near: np.ndarray, far: np.ndarray) -> np.ndarray:
        """near/far are int16 mono arrays of exactly one block; returns the cleaned near end."""
        far_bytes = np.ascontiguousarray(far, dtype="<i2").tobytes()
        near_bytes = np.ascontiguousarray(near, dtype="<i2").tobytes()
        if self.processor.aec_enabled():
            self.processor.process_reverse_stream(far_bytes)
        return np.frombuffer(self.processor.process_stream(near_bytes), dtype="<i2").copy()


def pick_device(sd, kind: str, requested: str | None):
    """Device index or name for one direction; without a request prefer the WASAPI twin of the
    default device, because MME adds well over 100 ms of latency."""
    if requested:
        return int(requested) if requested.isdigit() else requested

    default = sd.default.device[0 if kind == "input" else 1]
    if default is None or default < 0:
        return None
    name = sd.query_devices(default)["name"]
    for index, device in enumerate(sd.query_devices()):
        host = sd.query_hostapis(device["hostapi"])["name"]
        if host == "Windows WASAPI" and device[f"max_{kind}_channels"] > 0 and device["name"].startswith(name):
            return index
    return default


def run_stream(args: argparse.Namespace, pipe: bool, monitor: bool) -> int:
    import sounddevice as sd

    rate = args.rate
    block = rate // 100
    apm = Apm(rate, aec=not args.no_aec, ns_level=args.ns_level, agc=not args.no_agc)

    far_queue: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=64)
    near_queue: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=64)
    stop = threading.Event()
    stdin_closed = threading.Event()
    delay_ready = threading.Event()

    def callback(indata, outdata, frames, time_info, status) -> None:
        if status:
            log(f"stream status: {status}")
        if not delay_ready.is_set():
            delay_ms = int((time_info.outputBufferDacTime - time_info.currentTime) * 1000)
            if delay_ms >= 0:
                apm.set_delay(delay_ms)
                delay_ready.set()
                log(f"aec stream delay: {delay_ms} ms")

        try:
            far = far_queue.get_nowait()
        except queue.Empty:
            far = np.zeros(frames, dtype=np.int16)

        cleaned = apm.process(indata[:, 0], far)

        out = np.zeros(frames, dtype=np.float32)
        if pipe and not args.no_playback:
            out += far.astype(np.float32)
        if monitor:
            out += cleaned.astype(np.float32) * args.monitor_gain
        outdata[:, 0] = np.clip(out, -32768, 32767).astype(np.int16)

        try:
            near_queue.put_nowait(cleaned)
        except queue.Full:
            pass  # the reader is behind: dropping one block is better than blocking the callback

    def read_stdin() -> None:
        size = block * 2 * 2  # stereo s16le
        stream = sys.stdin.buffer
        while not stop.is_set():
            data = stream.read(size)
            if len(data) < size:
                stdin_closed.set()
                return
            frames = np.frombuffer(data, dtype="<i2").reshape(-1, 2)
            mono = ((frames[:, 0].astype(np.int32) + frames[:, 1].astype(np.int32)) // 2).astype(np.int16)
            try:
                far_queue.put(mono, timeout=0.2)
            except queue.Full:
                pass

    def write_stdout() -> None:
        out = sys.stdout.buffer
        while not stop.is_set():
            try:
                cleaned = near_queue.get(timeout=0.2)
            except queue.Empty:
                continue
            stereo = np.repeat(cleaned.reshape(-1, 1), 2, axis=1).astype("<i2")
            out.write(stereo.tobytes())
            out.flush()

    if pipe:
        threading.Thread(target=read_stdin, daemon=True).start()
        threading.Thread(target=write_stdout, daemon=True).start()

    started = time.time()
    device = (pick_device(sd, "input", args.input), pick_device(sd, "output", args.output))
    with sd.Stream(
        samplerate=rate,
        blocksize=block,
        dtype="int16",
        channels=1,
        device=device,
        latency=args.latency,
        callback=callback,
    ) as stream:
        log(f"apm running: {stream.samplerate} Hz, device={stream.device}, aec={not args.no_aec} ns_level={args.ns_level} agc={not args.no_agc}")
        while not stop.is_set():
            if stdin_closed.is_set():
                log("stdin closed")
                break
            if args.seconds and time.time() - started > args.seconds:
                break
            time.sleep(0.1)

    stop.set()
    return 0


def selftest(args: argparse.Namespace) -> int:
    """Echo + noise in, echo + noise out: reports how much of both the APM removed."""
    rate = args.rate
    block = rate // 100
    seconds = 4.0
    total = int(rate * seconds)
    rng = np.random.default_rng(7)

    # Far end: band-limited noise gated at 2 Hz, a rough stand-in for speech.
    t = np.arange(total) / rate
    gate = (np.sin(2 * np.pi * 2.0 * t) > 0).astype(np.float32)
    far = rng.standard_normal(total).astype(np.float32) * gate
    far = np.convolve(far, np.ones(8, dtype=np.float32) / 8, mode="same")
    far_i16 = np.clip(far * 9000, -32768, 32767).astype(np.int16)

    delay = int(0.030 * rate)
    echo = np.zeros(total, dtype=np.float32)
    echo[delay:] = far[:-delay] * 0.5
    noise = rng.standard_normal(total).astype(np.float32) * 250.0
    near_i16 = np.clip(echo + noise, -32768, 32767).astype(np.int16)

    apm = Apm(rate, aec=True, ns_level=args.ns_level, agc=False)
    apm.set_delay(0)
    out = np.zeros(total, dtype=np.int16)
    for i in range(0, total - block, block):
        out[i : i + block] = apm.process(near_i16[i : i + block], far_i16[i : i + block])

    tail = slice(total // 2, total - block)
    rms_in = float(np.sqrt(np.mean(near_i16[tail].astype(np.float64) ** 2)))
    rms_out = float(np.sqrt(np.mean(out[tail].astype(np.float64) ** 2)))
    reduction_db = 20 * np.log10(max(rms_in, 1e-9) / max(rms_out, 1e-9))

    result = {
        "mode": "selftest",
        "rate": rate,
        "aec": True,
        "ns_level": args.ns_level,
        "rms_in": round(rms_in, 2),
        "rms_out": round(rms_out, 2),
        "reduction_db": round(float(reduction_db), 2),
        "pass": bool(reduction_db >= 6.0),
    }
    print(json.dumps(result))
    return 0 if result["pass"] else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pipe", action="store_true", help="engine sidecar mode (stdin far end, stdout near end)")
    parser.add_argument("--monitor", action="store_true", help="play the cleaned microphone back")
    parser.add_argument("--selftest", action="store_true", help="synthetic echo + noise check")
    parser.add_argument("--rate", type=int, default=DEFAULT_RATE)
    parser.add_argument("--ns-level", type=int, default=2, choices=[0, 1, 2, 3], help="0 low .. 3 very high")
    parser.add_argument("--no-aec", action="store_true")
    parser.add_argument("--no-agc", action="store_true")
    parser.add_argument("--no-playback", action="store_true", help="pipe mode: do not play the far end")
    parser.add_argument("--monitor-gain", type=float, default=1.0)
    parser.add_argument("--input", help="input device index or name (default: WASAPI twin of the default mic)")
    parser.add_argument("--output", help="output device index or name (default: WASAPI twin of the default speaker)")
    parser.add_argument("--latency", default="low", choices=["low", "high"])
    parser.add_argument("--seconds", type=float, default=0.0, help="stop after N seconds (0 = until stdin closes)")
    args = parser.parse_args()

    if args.selftest:
        return selftest(args)
    if args.pipe or args.monitor:
        return run_stream(args, pipe=args.pipe, monitor=args.monitor)
    parser.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
