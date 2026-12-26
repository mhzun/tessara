/**
 * 浏览器里的语音：getUserMedia（原生 3A）→ AudioWorklet（RNNoise）→ WebCodecs Opus → RTP，
 * 播放方向是同一条链反过来。传输与加密由外部注入，这里只管音频。
 */
import { RTP_PAYLOAD_TYPE_OPUS, packRtp, unpackRtp } from '../core/framing'
import type { LogFn } from '../core/peer'
import captureWorkletUrl from './worklets/capture.ts?worker&url'
import playbackWorkletUrl from './worklets/playback.ts?worker&url'

const SAMPLE_RATE = 48000
const FRAME_SAMPLES = 960
const FRAME_MICROSECONDS = 20000
/** 语音激活：电平低于阈值后继续保留这么久的尾音（帧数，每帧 20 ms）。 */
const VAD_HOLD_FRAMES = 18
/** 语音激活的迟滞（电平单位，1 单位 = 0.6 dB）：已经开麦后回落到「阈值 - 这个值」以内都算还在说。 */
const VAD_HYSTERESIS = 10
/** 门控渐变的采样数（10 ms）：开麦 / 关麦时不直接切，避免咔哒声。 */
const GATE_RAMP_SAMPLES = 480

export type VoiceMode = 'vad' | 'ptt'

export interface VoiceOptions {
  inputDeviceId: string
  outputDeviceId: string
  /** 浏览器 3A，作为 getUserMedia 约束。 */
  echoCancellation: boolean
  noiseSuppression: boolean
  autoGainControl: boolean
  /** 在原生降噪之后再加一层 RNNoise（WASM）。 */
  rnnoise: boolean
  stereo: boolean
  /** 麦克风增益 0–200（%）。 */
  inputGain: number
  /** 语音音量 0–100（%）。 */
  outputVolume: number
  /** 语音激活灵敏度 0–100：电平高于它才发送。 */
  sensitivity: number
  mode: VoiceMode
  pttActive: boolean
  muted: boolean
  deafened: boolean
  /** Opus 码率（bps）。 */
  bitrate: number
}

export const defaultVoiceOptions: VoiceOptions = {
  inputDeviceId: '',
  outputDeviceId: '',
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: false,
  rnnoise: true,
  stereo: false,
  inputGain: 100,
  outputVolume: 100,
  sensitivity: 35,
  mode: 'vad',
  pttActive: false,
  muted: false,
  deafened: false,
  bitrate: 32000,
}

export interface VoiceStats {
  sent: number
  received: number
  decoded: number
  played: number
  lost: number
  jitterMs: number
  /** 播放端抖动缓冲被抽干的次数（一次就是一次断续）。 */
  underruns: number
  /** 播放端当前抖动缓冲目标延迟（毫秒）。 */
  bufferMs: number
}

export interface VoiceDevices {
  inputs: MediaDeviceInfo[]
  outputs: MediaDeviceInfo[]
}

/** RMS（0..1）换算成 -60 dBFS..0 dBFS 上的 0..100 电平。 */
export function levelOf(rms: number): number {
  const db = 20 * Math.log10(Math.max(rms, 1e-5))
  return Math.max(0, Math.min(100, Math.round(((db + 60) / 60) * 100)))
}

/** 改了这些就得重新申请麦克风（约束变了）。 */
const RESTART_KEYS: (keyof VoiceOptions)[] = ['inputDeviceId', 'echoCancellation', 'noiseSuppression', 'autoGainControl', 'stereo']

type SinkContext = AudioContext & { setSinkId?: (deviceId: string) => Promise<void> }

/** 在给定音频上下文里播放测试音：左 → 右 → 中，各 0.4 秒。 */
async function playToneOn(context: AudioContext): Promise<void> {
  if (context.state === 'suspended') await context.resume()

  const start = context.currentTime + 0.02
  const pans = [-1, 1, 0]
  pans.forEach((pan, index) => {
    const at = start + index * 0.4
    const oscillator = context.createOscillator()
    oscillator.type = 'sine'
    oscillator.frequency.value = 440 + index * 110
    const panner = context.createStereoPanner()
    panner.pan.value = pan
    const envelope = context.createGain()
    envelope.gain.setValueAtTime(0, at)
    envelope.gain.linearRampToValueAtTime(0.2, at + 0.03)
    envelope.gain.setValueAtTime(0.2, at + 0.32)
    envelope.gain.linearRampToValueAtTime(0, at + 0.38)
    oscillator.connect(panner).connect(envelope).connect(context.destination)
    oscillator.start(at)
    oscillator.stop(at + 0.4)
  })
  await new Promise<void>((resolve) => window.setTimeout(resolve, 1250))
}

/** 不在房间里也能试听输出设备：临时开一个音频上下文放完就关。 */
export async function playStandaloneTone(): Promise<void> {
  const context = new AudioContext({ latencyHint: 'interactive' })
  try {
    await playToneOn(context)
  } finally {
    await context.close()
  }
}

export class BrowserVoiceSession {
  localLevel = 0
  remoteLevel = 0
  /** 播放 worklet 实际写到输出的帧数。 */
  remoteFrames = 0
  readonly stats: VoiceStats = { sent: 0, received: 0, decoded: 0, played: 0, lost: 0, jitterMs: 0, underruns: 0, bufferMs: 0 }
  /** 当前是否处于「说话中」（语音激活过阈值，或按着按键）。 */
  speaking = false

  private context: AudioContext | null = null
  private stream: MediaStream | null = null
  private capture: AudioWorkletNode | null = null
  private playback: AudioWorkletNode | null = null
  private inputGainNode: GainNode | null = null
  private outputGainNode: GainNode | null = null
  private monitorGain: GainNode | null = null
  private encoder: AudioEncoder | null = null
  private decoder: AudioDecoder | null = null
  private sequence = Math.floor(Math.random() * 65536)
  private timestamp = Math.floor(Math.random() * 0xffffffff) >>> 0
  private readonly ssrc = Math.floor(Math.random() * 0xffffffff) >>> 0
  private encodeTime = 0
  private decodeTime = 0
  private channels = 1
  private lastSequence = -1
  private lastTimestamp = -1
  private lastArrivalAt = 0
  private jitter = 0
  /** 语音激活（VAD）的开关状态、尾音剩余帧数与门控增益（0..1，渐变用）。 */
  private vadOpen = false
  private holdFrames = 0
  private gateGain = 0
  private stopped = false

  constructor(
    private readonly send: (packet: Uint8Array) => void,
    private readonly log: LogFn,
    private options: VoiceOptions,
  ) {}

  /** WebCodecs 是硬性要求：没有它页面里就没有 Opus 编解码器。 */
  static supported(): boolean {
    return (
      typeof AudioEncoder !== 'undefined' &&
      typeof AudioDecoder !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function'
    )
  }

  static async listDevices(): Promise<VoiceDevices> {
    if (typeof navigator.mediaDevices?.enumerateDevices !== 'function') return { inputs: [], outputs: [] }
    const all = await navigator.mediaDevices.enumerateDevices()
    return {
      inputs: all.filter((device) => device.kind === 'audioinput'),
      outputs: all.filter((device) => device.kind === 'audiooutput'),
    }
  }

  async start(): Promise<void> {
    const options = this.options
    this.channels = options.stereo ? 2 : 1

    // `latency` 是真实约束，但 DOM 类型里没有。
    const audio = {
      echoCancellation: options.echoCancellation,
      noiseSuppression: options.noiseSuppression,
      autoGainControl: options.autoGainControl,
      channelCount: { ideal: this.channels },
      sampleRate: { ideal: SAMPLE_RATE },
      latency: { ideal: 0.01 },
    } as MediaTrackConstraints
    if (options.inputDeviceId) audio.deviceId = { exact: options.inputDeviceId }

    this.stream = await navigator.mediaDevices.getUserMedia({ audio, video: false })

    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' })
    this.context = context
    if (context.state === 'suspended') await context.resume()
    if (options.outputDeviceId) await this.applySink(options.outputDeviceId)

    await context.audioWorklet.addModule(captureWorkletUrl)
    await context.audioWorklet.addModule(playbackWorkletUrl)

    const source = context.createMediaStreamSource(this.stream)
    const inputGain = context.createGain()
    inputGain.gain.value = options.inputGain / 100
    this.inputGainNode = inputGain

    const capture = new AudioWorkletNode(context, 'mesh-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: this.channels,
      channelCountMode: 'explicit',
      processorOptions: { rnnoise: options.rnnoise, channels: this.channels },
    })
    const silent = context.createGain()
    silent.gain.value = 0
    const monitor = context.createGain()
    monitor.gain.value = 0
    this.monitorGain = monitor
    source.connect(inputGain).connect(capture).connect(silent).connect(context.destination)
    capture.connect(monitor).connect(context.destination)
    capture.port.onmessage = (event) => this.onCaptured(event.data as { pcm: ArrayBuffer; rms: number; channels: number })
    if (options.muted) capture.port.postMessage({ type: 'mute', value: true })
    this.capture = capture

    const playback = new AudioWorkletNode(context, 'mesh-playback', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    })
    const outputGain = context.createGain()
    outputGain.gain.value = options.deafened ? 0 : options.outputVolume / 100
    this.outputGainNode = outputGain
    playback.connect(outputGain).connect(context.destination)
    playback.port.onmessage = (event) => {
      const message = event.data as { level: number; frames: number; underruns?: number; delayMs?: number }
      this.remoteLevel = levelOf(message.level)
      this.remoteFrames = message.frames
      if (typeof message.underruns === 'number') this.stats.underruns = message.underruns
      if (typeof message.delayMs === 'number') this.stats.bufferMs = message.delayMs
    }
    this.playback = playback

    const encoder = new AudioEncoder({
      output: (chunk) => this.onEncoded(chunk),
      error: (error) => this.log('error', `编码器：${error.message}`),
    })
    this.encoder = encoder
    this.configureEncoder(options.bitrate)

    const decoder = new AudioDecoder({
      output: (data) => this.onDecoded(data),
      error: (error) => this.log('error', `解码器：${error.message}`),
    })
    decoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 2 })
    this.decoder = decoder

    const label = this.stream.getAudioTracks()[0]?.label || '默认麦克风'
    this.log(
      'info',
      `麦克风：${label} · 3A ${Number(options.echoCancellation)}${Number(options.noiseSuppression)}${Number(options.autoGainControl)} · RNNoise ${options.rnnoise ? '开' : '关'} · ${this.channels} 声道 · ${Math.round(options.bitrate / 1000)} kbps`,
    )
  }

  /** 把对端发来的一个已解密 RTP 包送进解码器。 */
  receive(packet: Uint8Array): void {
    const rtp = unpackRtp(packet)
    if (!rtp || rtp.payload.length === 0) return
    this.stats.received++
    this.trackSequence(rtp.sequence, rtp.timestamp)

    const decoder = this.decoder
    if (!decoder || decoder.state !== 'configured' || this.stopped) return
    try {
      decoder.decode(
        new EncodedAudioChunk({
          type: 'key',
          timestamp: this.decodeTime,
          duration: FRAME_MICROSECONDS,
          data: rtp.payload,
        }),
      )
      this.decodeTime += FRAME_MICROSECONDS
    } catch (error) {
      this.log('warn', `解码：${String(error)}`)
    }
  }

  /**
   * 应用设置变更。能热改的立即生效；返回 true 表示涉及 getUserMedia 约束，需要调用方重启会话。
   */
  update(patch: Partial<VoiceOptions>): boolean {
    const before = this.options
    this.options = { ...before, ...patch }
    const options = this.options

    if (this.capture && before.muted !== options.muted) this.capture.port.postMessage({ type: 'mute', value: options.muted })
    if (this.capture && before.rnnoise !== options.rnnoise) this.capture.port.postMessage({ type: 'rnnoise', value: options.rnnoise })
    if (this.inputGainNode && before.inputGain !== options.inputGain) this.inputGainNode.gain.value = options.inputGain / 100
    if (this.outputGainNode && (before.outputVolume !== options.outputVolume || before.deafened !== options.deafened)) {
      this.outputGainNode.gain.value = options.deafened ? 0 : options.outputVolume / 100
    }
    if (this.encoder && before.bitrate !== options.bitrate && this.encoder.state === 'configured') {
      this.configureEncoder(options.bitrate)
    }
    if (before.outputDeviceId !== options.outputDeviceId && options.outputDeviceId) void this.applySink(options.outputDeviceId)

    return RESTART_KEYS.some((key) => before[key] !== options[key])
  }

  /** 播放测试音：左 → 右 → 中，各 0.4 秒。 */
  async playTestTone(): Promise<void> {
    const context = this.context
    if (!context) throw new Error('语音会话尚未启动')
    await playToneOn(context)
  }

  /** 本地试听：把麦克风直接送到扬声器（请戴耳机，否则会啸叫）。 */
  setMonitor(on: boolean): void {
    if (this.monitorGain) this.monitorGain.gain.value = on ? 1 : 0
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.speaking = false
    try {
      this.encoder?.close()
    } catch {
      /* 已关闭 */
    }
    try {
      this.decoder?.close()
    } catch {
      /* 已关闭 */
    }
    this.capture?.disconnect()
    this.playback?.disconnect()
    this.inputGainNode?.disconnect()
    this.outputGainNode?.disconnect()
    this.monitorGain?.disconnect()
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    await this.context?.close()
    this.context = null
    this.stream = null
    this.capture = null
    this.playback = null
    this.inputGainNode = null
    this.outputGainNode = null
    this.monitorGain = null
    this.encoder = null
    this.decoder = null
  }

  private configureEncoder(bitrate: number): void {
    this.encoder?.configure({
      codec: 'opus',
      sampleRate: SAMPLE_RATE,
      numberOfChannels: this.channels,
      bitrate,
      // bitrateMode 在规范里，但 DOM 类型里没有。
      bitrateMode: 'constant',
      latencyMode: 'interactive',
    } as AudioEncoderConfig)
  }

  private async applySink(deviceId: string): Promise<void> {
    const context = this.context as SinkContext | null
    if (!context || typeof context.setSinkId !== 'function') return
    try {
      await context.setSinkId(deviceId)
    } catch (error) {
      this.log('warn', `切换输出设备失败：${String(error)}`)
    }
  }

  /** 丢包（按序号缺口）与 RFC 3550 抖动估计（毫秒）。 */
  private trackSequence(sequence: number, timestamp: number): void {
    const now = performance.now()
    const expected = this.lastSequence < 0 ? 0 : (sequence - this.lastSequence) & 0xffff
    if (expected > 1 && expected < 1000) this.stats.lost += expected - 1
    this.lastSequence = sequence

    // 只对时间戳连续的包估计抖动（中间丢包时重新建立基准），到达间隔相对 20 ms 的偏差就是抖动。
    const contiguous = this.lastTimestamp >= 0 && ((timestamp - this.lastTimestamp) >>> 0) === FRAME_SAMPLES
    if (contiguous && this.lastArrivalAt > 0) {
      const deltaMs = now - this.lastArrivalAt - FRAME_MICROSECONDS / 1000
      this.jitter += (Math.abs(deltaMs) - this.jitter) / 16
      this.stats.jitterMs = Math.round(this.jitter * 10) / 10
    }
    this.lastTimestamp = timestamp
    this.lastArrivalAt = now
  }

  /**
   * 是否在收音：静音一律关；按键说话看按键；语音激活看电平（到阈值即开，回落到阈值以下还有
   * 迟滞与尾音，整句说话不会被切成一段一段）。
   */
  private isOpen(): boolean {
    const options = this.options
    if (options.muted) {
      this.vadOpen = false
      this.holdFrames = 0
      return false
    }
    if (options.mode === 'ptt') {
      this.vadOpen = false
      return options.pttActive
    }
    const gate = options.sensitivity
    const soft = Math.max(0, gate - VAD_HYSTERESIS)
    if (this.localLevel >= gate) {
      this.vadOpen = true
      this.holdFrames = VAD_HOLD_FRAMES
    } else if (this.vadOpen) {
      if (this.localLevel >= soft) this.holdFrames = VAD_HOLD_FRAMES
      else if (this.holdFrames > 0) this.holdFrames -= 1
      if (this.holdFrames <= 0) this.vadOpen = false
    }
    return this.vadOpen
  }

  /**
   * 门控：开麦 / 关麦时按 10 ms 线性渐变缩放采样，避免直接切断带来的咔哒声；
   * 关麦时整帧清零（只发静音帧，麦克风内容不出本机）。
   */
  private applyGate(pcm: Int16Array, channels: number, target: number): void {
    if (this.gateGain === target) {
      if (target === 0) pcm.fill(0)
      return
    }
    const frames = pcm.length / channels
    const ramp = Math.min(GATE_RAMP_SAMPLES, frames)
    const step = (target - this.gateGain) / ramp
    let gain = this.gateGain
    for (let i = 0; i < frames; i++) {
      gain = i < ramp ? Math.max(0, Math.min(1, gain + step)) : target
      if (gain === 1) continue
      const base = i * channels
      for (let c = 0; c < channels; c++) pcm[base + c] = Math.round(pcm[base + c] * gain)
    }
    this.gateGain = target
  }

  private onCaptured(frame: { pcm: ArrayBuffer; rms: number; channels: number }): void {
    const options = this.options
    this.localLevel = levelOf(frame.rms)
    const open = this.isOpen()
    this.speaking = open && !options.muted

    // 语音流永远连续：不收音的帧发静音（全零 PCM），这样对端的抖动缓冲不会因为停顿被抽干，
    // 语音激活也就不会把一句话切成一段一段（这正是以前「对方声音一卡一卡」的主要原因）。
    const pcm = new Int16Array(frame.pcm)
    this.applyGate(pcm, frame.channels, this.speaking ? 1 : 0)

    const encoder = this.encoder
    if (this.stopped || !encoder || encoder.state !== 'configured') return

    const data = new AudioData({
      format: 's16',
      sampleRate: SAMPLE_RATE,
      numberOfFrames: FRAME_SAMPLES,
      numberOfChannels: frame.channels,
      timestamp: this.encodeTime,
      data: pcm,
    })
    this.encodeTime += FRAME_MICROSECONDS
    try {
      encoder.encode(data)
    } catch (error) {
      this.log('warn', `编码：${String(error)}`)
    } finally {
      data.close()
    }
  }

  private onEncoded(chunk: EncodedAudioChunk): void {
    // 第一个 Opus 包只带编码器的 6.5 ms 前视（pre-skip），不是音频。
    if (chunk.duration !== null && chunk.duration < FRAME_MICROSECONDS / 2) return

    const payload = new Uint8Array(chunk.byteLength)
    chunk.copyTo(payload)
    const packet = packRtp(RTP_PAYLOAD_TYPE_OPUS, this.sequence, this.timestamp, this.ssrc, payload)
    this.sequence = (this.sequence + 1) & 0xffff
    this.timestamp = (this.timestamp + FRAME_SAMPLES) >>> 0
    this.stats.sent++
    this.send(packet)
  }

  private onDecoded(data: AudioData): void {
    this.stats.decoded++
    if (this.stopped) {
      data.close()
      return
    }

    const frames = data.numberOfFrames
    const channels = data.numberOfChannels
    const planar = new Float32Array(frames * channels)
    try {
      for (let channel = 0; channel < channels; channel++) {
        data.copyTo(planar.subarray(channel * frames, (channel + 1) * frames), {
          planeIndex: channel,
          format: 'f32-planar',
        })
      }
    } finally {
      data.close()
    }

    const stereo = new Float32Array(frames * 2)
    for (let i = 0; i < frames; i++) {
      const left = planar[i]
      stereo[2 * i] = left
      stereo[2 * i + 1] = channels > 1 ? planar[frames + i] : left
    }

    this.playback?.port.postMessage({ pcm: stereo.buffer }, [stereo.buffer])
    this.stats.played++
  }
}
