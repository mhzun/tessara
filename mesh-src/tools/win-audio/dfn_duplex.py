#!/usr/bin/env python3
"""DeepFilterNet3 real-time microphone denoiser.

DeepFilterNet ships as a file/CLI tool, not as a streaming API. This script wires it to a live
microphone the way the reference Rust implementation does: the exported ONNX graphs run one
10 ms hop at a time, the deep-filtering stage keeps its own rolling spectrogram buffers, and the
GRU state is carried from hop to hop.

Engine sidecar (--pipe):
    stdin  : s16le 48 kHz stereo PCM to play. DeepFilterNet has no echo canceller, so this is
             only played, never used as a reference.
    stdout : s16le 48 kHz stereo PCM of the denoised microphone.

Standalone:
    python dfn_duplex.py --monitor      hear the denoised microphone
    python dfn_duplex.py --selftest     synthetic noise check, no sound card needed

Dependencies: onnxruntime, onnx, deepfilterlib, numpy, sounddevice (see requirements.txt).
"""

import argparse
import configparser
import json
import os
import queue
import shutil
import sys
import tarfile
import threading
import time
import urllib.request
from collections import deque

import numpy as np

MODEL_NAME = "DeepFilterNet3"
MODEL_ARCHIVE = f"{MODEL_NAME}_onnx.tar.gz"
MODEL_URL = f"https://github.com/Rikorose/DeepFilterNet/raw/main/models/{MODEL_ARCHIVE}"

# RuntimeParams defaults of the reference implementation (libDF/src/lib.rs).
MIN_DB_THRESH = -15.0
MAX_DB_ERB_THRESH = 35.0
MAX_DB_DF_THRESH = 20.0


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


REQUIRED_FILES = ("enc.onnx", "erb_dec.onnx", "df_dec.onnx", "config.ini")


def is_complete(directory: str) -> bool:
    return all(
        os.path.isfile(os.path.join(directory, name)) and os.path.getsize(os.path.join(directory, name)) > 0
        for name in REQUIRED_FILES
    )


def resolve_model_dir(requested: str | None) -> str:
    """Directory with enc.onnx / erb_dec.onnx / df_dec.onnx / config.ini."""
    if requested:
        return requested

    cache = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~/.cache"), "DeepFilterNet", "Cache")
    cached = os.path.join(cache, f"{MODEL_NAME}_onnx")
    if is_complete(cached):
        return cached

    os.makedirs(cache, exist_ok=True)
    # Download and unpack into per-process paths: two helpers starting at once must not read each
    # other's half-written files.
    archive = os.path.join(cache, f"{MODEL_ARCHIVE}.{os.getpid()}.part")
    staging = f"{cached}.{os.getpid()}"
    log(f"downloading {MODEL_URL}")
    # urllib uses the system trust store, so a machine behind a TLS-inspecting proxy is fine here.
    urllib.request.urlretrieve(MODEL_URL, archive)
    with tarfile.open(archive) as tar:
        tar.extractall(staging, filter="data")
    os.remove(archive)

    model_dir = next((root for root, _, files in os.walk(staging) if "enc.onnx" in files), None)
    if model_dir is None or not is_complete(model_dir):
        raise RuntimeError(f"the downloaded {MODEL_ARCHIVE} does not contain {', '.join(REQUIRED_FILES)}")

    if os.path.isdir(cached):
        shutil.rmtree(cached)
    os.replace(model_dir, cached)
    shutil.rmtree(staging, ignore_errors=True)
    return cached


def load_stateful_graph(path: str):
    """Rewires an exported graph for hop-by-hop streaming.

    The graphs are meant to be pulsed (tract keeps the temporal state inside the runnable), which
    onnxruntime does not do, so the state is moved to graph inputs and outputs:

    * every zero-padding node in front of a time-mixing convolution gets an input that receives
      the past frames instead of zeros;
    * every GRU gets its initial state as an input and returns its final state as an output.

    Returns the serialized graph, the number of past frames each padded input needs and the
    hidden sizes of the GRUs.
    """
    import onnx
    from onnx import TensorProto, helper

    model = onnx.load(path)
    graph = model.graph
    inputs = {value.name: value for value in graph.input}
    history = {}

    for pad in [node for node in graph.node if node.op_type == "Pad" and node.input[0] in inputs]:
        conv = next(node for node in graph.node if pad.output[0] in node.input)
        kernel = next(attribute.ints for attribute in conv.attribute if attribute.name == "kernel_shape")
        name = f"{pad.input[0]}_padded"
        for node in graph.node:
            for index, value in enumerate(node.input):
                if value == pad.output[0]:
                    node.input[index] = name
        shape = [
            dim.dim_value if dim.HasField("dim_value") else 1
            for dim in inputs[pad.input[0]].type.tensor_type.shape.dim
        ]
        shape[2] = kernel[0]
        history[name] = kernel[0] - 1
        graph.node.remove(pad)
        graph.input.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, shape))

    used = {value for node in graph.node for value in node.input}
    for index in reversed(range(len(graph.input))):
        if graph.input[index].name in inputs and graph.input[index].name not in used:
            del graph.input[index]

    hidden_sizes = []
    for index, gru in enumerate(node for node in graph.node if node.op_type == "GRU"):
        hidden = next(attribute.i for attribute in gru.attribute if attribute.name == "hidden_size")
        gru.input[5] = f"gru_h_in_{index}"
        gru.output[1] = f"gru_h_out_{index}"
        graph.input.append(helper.make_tensor_value_info(f"gru_h_in_{index}", TensorProto.FLOAT, [1, 1, hidden]))
        graph.output.append(helper.make_tensor_value_info(f"gru_h_out_{index}", TensorProto.FLOAT, [1, 1, hidden]))
        hidden_sizes.append(hidden)

    return model.SerializeToString(), history, hidden_sizes


class Denoiser:
    """One hop in, one hop out, every piece of state carried between calls."""

    def __init__(self, model_dir: str, atten_limit_db: float | None = None, threads: int = 1) -> None:
        import onnxruntime as ort
        from libdf import DF, erb, erb_inv, erb_norm, unit_norm

        self.erb = erb
        self.erb_inv = erb_inv
        self.erb_norm = erb_norm
        self.unit_norm = unit_norm

        config = configparser.ConfigParser()
        config.read(os.path.join(model_dir, "config.ini"))
        df_cfg, model_cfg = config["df"], config["deepfilternet"]

        self.rate = int(df_cfg["sr"])
        fft_size = int(df_cfg["fft_size"])
        self.hop = int(df_cfg["hop_size"])
        self.nb_erb = int(df_cfg["nb_erb"])
        self.nb_df = int(df_cfg["nb_df"])
        self.df_order = int(df_cfg["df_order"])
        conv_lookahead = int(model_cfg["conv_lookahead"])
        self.lookahead = max(conv_lookahead, int(df_cfg["df_lookahead"]))
        if "norm_alpha" in df_cfg:
            self.alpha = float(df_cfg["norm_alpha"])
        else:
            self.alpha = float(np.exp(-self.hop / (float(df_cfg["norm_tau"]) * self.rate)))
        self.atten_limit = None if atten_limit_db is None else 10 ** (-abs(atten_limit_db) / 20)

        self.state = DF(
            sr=self.rate,
            fft_size=fft_size,
            hop_size=self.hop,
            nb_bands=self.nb_erb,
            min_nb_erb_freqs=int(df_cfg["min_nb_erb_freqs"]),
        )
        self.erb_fb = self.state.erb_widths()  # uint64, the type libdf expects
        self.bins = fft_size // 2 + 1

        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        providers = ["CPUExecutionProvider"]
        encoder, enc_history, enc_hidden = load_stateful_graph(os.path.join(model_dir, "enc.onnx"))
        erb_graph, _, erb_hidden = load_stateful_graph(os.path.join(model_dir, "erb_dec.onnx"))
        df_graph, df_history, df_hidden = load_stateful_graph(os.path.join(model_dir, "df_dec.onnx"))
        self.enc = ort.InferenceSession(encoder, options, providers=providers)
        self.erb_dec = ort.InferenceSession(erb_graph, options, providers=providers)
        self.df_dec = ort.InferenceSession(df_graph, options, providers=providers)
        self.enc_state = [np.zeros((1, 1, size), dtype=np.float32) for size in enc_hidden]
        self.erb_state = [np.zeros((1, 1, size), dtype=np.float32) for size in erb_hidden]
        self.df_state = [np.zeros((1, 1, size), dtype=np.float32) for size in df_hidden]

        erb_frames = enc_history["feat_erb_padded"]
        self.erb_history = deque(
            [np.zeros(self.nb_erb, dtype=np.float32)] * erb_frames, maxlen=erb_frames + 1
        )
        self.cplx_history = deque(
            [np.zeros(self.nb_df, dtype=np.complex64)] * erb_frames, maxlen=erb_frames + 1
        )
        c0_frames = df_history["c0_padded"]
        c0_shape = next(value for value in self.df_dec.get_inputs() if value.name == "c0_padded").shape
        self.c0_history = deque(
            [np.zeros((c0_shape[1], c0_shape[3]), dtype=np.float32)] * c0_frames, maxlen=c0_frames + 1
        )

        empty = np.zeros(self.bins, dtype=np.complex64)
        self.buf_x = deque([empty] * max(self.lookahead, self.df_order), maxlen=max(self.lookahead, self.df_order))
        self.buf_y = deque([empty] * (self.df_order + conv_lookahead), maxlen=self.df_order + conv_lookahead)
        self.silent = 0

    def process(self, chunk: np.ndarray) -> np.ndarray:
        """chunk: float32 mono of exactly one hop in [-1, 1]; returns the denoised hop."""
        hop = self.hop
        if float(np.mean(np.square(chunk, dtype=np.float64))) < 1e-7:
            self.silent += 1
        else:
            self.silent = 0
        if self.silent > 5:
            return np.zeros(hop, dtype=np.float32)

        # reset=False is essential: the Python binding otherwise resets the STFT/ISTFT state on
        # every call, which silently throws away the overlap between consecutive frames.
        frames = self.state.analysis(np.ascontiguousarray(chunk, dtype=np.float32)[None, :], False)
        if frames.shape[1] == 0:
            return np.zeros(hop, dtype=np.float32)  # STFT warm-up

        enhanced = self.enhance(frames[0, 0].astype(np.complex64))
        out = np.asarray(self.state.synthesis(np.ascontiguousarray(enhanced[None, None, :]), False)).reshape(-1)
        if out.size < hop:
            out = np.pad(out, (0, hop - out.size))
        return out[:hop].astype(np.float32, copy=False)

    def enhance(self, noisy: np.ndarray) -> np.ndarray:
        """One model step: a noisy frame in, the enhanced frame from `lookahead` hops ago out."""
        self.buf_x.append(noisy)
        self.buf_y.append(noisy)

        erb_feat = self.erb_norm(self.erb(noisy[None, None, :], self.erb_fb), self.alpha)
        cplx = self.unit_norm(noisy[None, None, : self.nb_df], self.alpha)
        self.erb_history.append(np.asarray(erb_feat, dtype=np.float32).reshape(self.nb_erb))
        self.cplx_history.append(np.asarray(cplx, dtype=np.complex64).reshape(self.nb_df))

        # [1, 1, history + 1, nb_erb] and [1, 2, history + 1, nb_df]: the first convolution sees the
        # same three frames it would see in a full-sequence run.
        feat_erb = np.ascontiguousarray(np.stack(self.erb_history)[None, None, :, :])
        feat_spec = np.ascontiguousarray(
            np.stack([np.stack([frame.real, frame.imag], axis=0) for frame in self.cplx_history], axis=1)[None]
        )

        encoded = self.enc.run(
            None,
            {
                "feat_erb_padded": feat_erb,
                "feat_spec_padded": feat_spec,
                **{f"gru_h_in_{index}": state for index, state in enumerate(self.enc_state)},
            },
        )
        e0, e1, e2, e3, emb, c0, lsnr = encoded[:7]
        self.enc_state = encoded[7:]
        lsnr = float(np.asarray(lsnr).reshape(-1)[0])
        c0 = np.asarray(c0, dtype=np.float32)
        self.c0_history.append(c0.reshape(c0.shape[1], c0.shape[3]))

        # The mask and the DF coefficients estimated from this hop belong to the frame that is
        # `lookahead` hops old, hence the delayed slot in the stage-1 buffer.
        spec = self.buf_y[self.df_order - 1].copy()
        if lsnr < MIN_DB_THRESH:
            spec[:] = 0
        elif lsnr <= MAX_DB_ERB_THRESH:
            decoded = self.erb_dec.run(
                None,
                {
                    "emb": emb,
                    "e3": e3,
                    "e2": e2,
                    "e1": e1,
                    "e0": e0,
                    **{f"gru_h_in_{index}": state for index, state in enumerate(self.erb_state)},
                },
            )
            self.erb_state = decoded[1:]
            # ERB gains are interpolated between band centres, not held constant per band.
            mask = self.erb_inv(np.asarray(decoded[0], dtype=np.float32).reshape(1, 1, self.nb_erb), self.erb_fb)
            spec *= np.asarray(mask, dtype=np.float32).reshape(self.bins)

            if lsnr <= MAX_DB_DF_THRESH:
                filtered = self.df_dec.run(
                    None,
                    {
                        "emb": emb,
                        "c0_padded": np.ascontiguousarray(np.stack(self.c0_history, axis=1)[None]),
                        **{f"gru_h_in_{index}": state for index, state in enumerate(self.df_state)},
                    },
                )
                self.df_state = filtered[2:]
                coefs = np.asarray(filtered[0]).reshape(self.nb_df, self.df_order, 2)
                complex_coefs = coefs[..., 0] + 1j * coefs[..., 1]
                low = np.zeros(self.nb_df, dtype=np.complex64)
                for order in range(self.df_order):
                    low += self.buf_x[order][: self.nb_df] * complex_coefs[:, order]
                spec[: self.nb_df] = low

        if self.atten_limit is not None:
            delayed_noisy = self.buf_x[len(self.buf_x) - self.lookahead - 1]
            spec = spec * (1 - self.atten_limit) + delayed_noisy * self.atten_limit
        return spec


def to_float(pcm: np.ndarray) -> np.ndarray:
    return pcm.astype(np.float32) / 32768.0


def to_int16(audio: np.ndarray) -> np.ndarray:
    return np.clip(np.round(audio * 32768.0), -32768, 32767).astype(np.int16)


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

    denoiser = Denoiser(resolve_model_dir(args.model_dir), args.atten_limit, args.threads)
    rate, block = denoiser.rate, denoiser.hop
    if args.rate != rate:
        raise SystemExit(f"the {MODEL_NAME} model runs at {rate} Hz; --rate {args.rate} is not supported")
    log(f"model ready: {rate} Hz, hop {block}, lookahead {denoiser.lookahead} hops")

    far_queue: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=64)
    near_queue: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=64)
    stop = threading.Event()
    stdin_closed = threading.Event()

    def callback(indata, outdata, frames, time_info, status) -> None:
        if status:
            log(f"stream status: {status}")

        try:
            far = far_queue.get_nowait()
        except queue.Empty:
            far = np.zeros(frames, dtype=np.int16)

        cleaned = to_int16(denoiser.process(to_float(indata[:, 0])))
        try:
            near_queue.put_nowait(cleaned)
        except queue.Full:
            pass  # the reader is behind: dropping one block is better than blocking the callback

        out = np.zeros(frames, dtype=np.float32)
        if pipe and not args.no_playback:
            out += far.astype(np.float32)
        if monitor:
            out += cleaned.astype(np.float32) * args.monitor_gain
        outdata[:, 0] = np.clip(out, -32768, 32767).astype(np.int16)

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
        log(f"dfn running: device={stream.device}, latency={stream.latency}")
        while not stop.is_set():
            if stdin_closed.is_set():
                log("stdin closed")
                break
            if args.seconds and time.time() - started > args.seconds:
                break
            time.sleep(0.1)

    stop.set()
    return 0


def speech_like(rate: int, seconds: float, rng: np.random.Generator) -> np.ndarray:
    """Voiced speech stand-in: a harmonic source with a moving pitch, syllable gating and a
    formant-shaped spectrum. A plain tone would be removed as noise by the model."""
    total = int(rate * seconds)
    t = np.arange(total) / rate
    pitch = 120 + 40 * np.sin(2 * np.pi * 0.7 * t)
    phase = 2 * np.pi * np.cumsum(pitch) / rate

    source = np.zeros(total)
    for harmonic in range(1, 40):
        frequency = pitch * harmonic
        weight = 1.0 / harmonic ** 0.6
        weight *= np.exp(-0.5 * ((frequency - 700) / 500) ** 2) + 0.6 * np.exp(-0.5 * ((frequency - 2200) / 700) ** 2)
        source += weight * np.sin(harmonic * phase + rng.uniform(0, 2 * np.pi))

    syllables = np.zeros(total)
    cursor = int(0.15 * rate)
    while cursor < total:
        length = int(rng.uniform(0.12, 0.28) * rate)
        syllables[cursor : cursor + length] = np.hanning(min(length, total - cursor))[: max(0, min(length, total - cursor))]
        cursor += length + int(rng.uniform(0.08, 0.25) * rate)
    signal = source * syllables
    return (signal / np.max(np.abs(signal)) * 0.4).astype(np.float32)


def selftest(args: argparse.Namespace) -> int:
    """Speech-like signal in white noise: reports SNR before/after, pause noise and real-time factor."""
    denoiser = Denoiser(resolve_model_dir(args.model_dir), args.atten_limit, args.threads)
    rate, hop = denoiser.rate, denoiser.hop
    seconds = 4.0
    total = int(rate * seconds)
    rng = np.random.default_rng(11)

    clean = speech_like(rate, seconds, rng)
    blocks = (np.abs(clean) > 0.01).reshape(-1, hop).any(axis=1)
    active = np.repeat(blocks, hop)
    speech_rms = float(np.sqrt(np.mean(clean[active] ** 2)))
    noise = rng.standard_normal(total).astype(np.float32)
    noise *= speech_rms * 10 ** (-5 / 20) / float(np.sqrt(np.mean(noise**2)))
    noisy = (clean + noise).astype(np.float32)

    out = np.zeros(total, dtype=np.float32)
    started = time.time()
    for i in range(0, total - hop, hop):
        out[i : i + hop] = denoiser.process(noisy[i : i + hop])
    elapsed = time.time() - started

    # The output trails the input by the STFT look-ahead, the model look-ahead and the block:
    # measure that delay instead of assuming it.
    n = total - 8 * hop
    snr_at = lambda lag: float(  # noqa: E731
        10 * np.log10(np.sum(clean[:n] ** 2) / max(1e-12, np.sum((out[lag : lag + n] - clean[:n]) ** 2)))
    )
    delay = max(range(0, 8 * hop, 48), key=snr_at)
    reference = clean[:n]
    error_in = noisy[:n] - reference
    error_out = out[delay : delay + n] - reference
    snr = lambda error: 10 * np.log10(np.sum(reference**2) / max(1e-12, np.sum(error**2)))  # noqa: E731
    rms = lambda x: float(np.sqrt(np.mean(np.square(x, dtype=np.float64))))  # noqa: E731
    paused = ~active[:n]
    delayed = out[delay : delay + n]

    result = {
        "mode": "selftest",
        "model": MODEL_NAME,
        "rate": rate,
        "hop": hop,
        "latency_ms": round(delay * 1000 / rate, 1),
        "snr_in_db": round(float(snr(error_in)), 2),
        "snr_out_db": round(float(snr(error_out)), 2),
        "pause_noise_reduction_db": round(20 * np.log10(rms(noisy[:n][paused]) / max(1e-9, rms(delayed[paused]))), 2),
        "rtf": round(elapsed / seconds, 3),
    }
    result["pass"] = bool(result["snr_out_db"] - result["snr_in_db"] >= 3.0 and result["rtf"] < 1.0)
    print(json.dumps(result))
    return 0 if result["pass"] else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pipe", action="store_true", help="engine sidecar mode (stdin far end, stdout near end)")
    parser.add_argument("--monitor", action="store_true", help="play the denoised microphone back")
    parser.add_argument("--selftest", action="store_true", help="synthetic noise check")
    parser.add_argument("--model-dir", help=f"directory with the {MODEL_NAME} ONNX files (default: download to the cache)")
    parser.add_argument("--atten-limit", type=float, default=None, help="cap the attenuation at N dB")
    parser.add_argument("--rate", type=int, default=48000, help="expected sample rate (the model is fixed at 48 kHz)")
    parser.add_argument("--threads", type=int, default=1, help="onnxruntime intra-op threads")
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
