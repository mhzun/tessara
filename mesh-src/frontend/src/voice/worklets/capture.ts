/**
 * 麦克风采集 worklet：每 480 采样（10 ms）过一遍 RNNoise，攒够 960 采样（20 ms）输出一个 Int16 帧。
 *
 * 采样到这里时浏览器自带的 3A（回声消除 / 降噪 / 自动增益）已经跑过；RNNoise 是在它之后再降一层，
 * 可以通过 processorOptions.rnnoise 或运行时的 { type: 'rnnoise' } 消息开关。
 * 双声道采集时每个声道各有一套 RNNoise 状态，输出是交织的 Int16。
 */
import './self-shim'
import { createRNNWasmModuleSync } from '@jitsi/rnnoise-wasm'

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor(options?: unknown)
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare function registerProcessor(name: string, processor: new (options?: any) => AudioWorkletProcessor): void

interface RnnnoiseModule {
  HEAPF32: Float32Array
  _malloc(size: number): number
  _rnnoise_create(model: number): number
  _rnnoise_process_frame(state: number, input: number, output: number): number
}

interface CaptureOptions {
  processorOptions?: { rnnoise?: boolean; channels?: number }
}

const RNNOISE_FRAME = 480
const OUTPUT_FRAME = 960

class MeshCaptureProcessor extends AudioWorkletProcessor {
  private readonly channels: number
  private readonly input: Float32Array[]
  private readonly output: Int16Array
  private inputFill = 0
  private outputFill = 0
  private muted = false
  private rnnoise = false
  private module: RnnnoiseModule | null = null
  private states: number[] = []
  private buffers: number[] = []

  constructor(options?: CaptureOptions) {
    super(options)
    this.channels = options?.processorOptions?.channels === 2 ? 2 : 1
    this.input = Array.from({ length: this.channels }, () => new Float32Array(RNNOISE_FRAME))
    this.output = new Int16Array(OUTPUT_FRAME * this.channels)
    this.rnnoise = options?.processorOptions?.rnnoise !== false
    if (this.rnnoise) this.enableRnnoise()

    this.port.onmessage = (event) => {
      const data = event.data as { type?: string; value?: unknown } | null
      if (data?.type === 'mute') this.muted = Boolean(data.value)
      else if (data?.type === 'rnnoise') {
        this.rnnoise = Boolean(data.value)
        if (this.rnnoise) this.enableRnnoise()
      }
    }
  }

  private enableRnnoise(): void {
    if (this.module) return
    const module = createRNNWasmModuleSync() as RnnnoiseModule
    this.states = Array.from({ length: this.channels }, () => module._rnnoise_create(0))
    this.buffers = Array.from({ length: this.channels }, () => module._malloc(RNNOISE_FRAME * 4))
    this.module = module
  }

  process(inputs: Float32Array[][]): boolean {
    const source = inputs[0]
    if (!source || source.length === 0) return true

    for (let i = 0; i < source[0].length; i++) {
      for (let c = 0; c < this.channels; c++) {
        const channel = source[c] ?? source[0]
        // RNNoise 要的是 int16 量程的采样，不是 [-1, 1]。
        this.input[c][this.inputFill] = this.muted ? 0 : channel[i] * 32768
      }
      this.inputFill++
      if (this.inputFill === RNNOISE_FRAME) {
        this.inputFill = 0
        this.denoiseFrame()
      }
    }

    return true
  }

  private denoiseFrame(): void {
    for (let c = 0; c < this.channels; c++) {
      let frame: Float32Array = this.input[c]
      const module = this.module
      if (this.rnnoise && module) {
        const heap = module.HEAPF32
        const offset = this.buffers[c] >> 2
        heap.set(this.input[c], offset)
        module._rnnoise_process_frame(this.states[c], this.buffers[c], this.buffers[c])
        frame = heap.subarray(offset, offset + RNNOISE_FRAME)
      }

      // outputFill 是这一帧里已经写好的采样数（0 或 480），各声道按同一采样位置交织写入。
      for (let i = 0; i < RNNOISE_FRAME; i++) {
        const sample = frame[i]
        this.output[(this.outputFill + i) * this.channels + c] = Math.max(-32768, Math.min(32767, Math.round(sample)))
      }
    }

    this.outputFill += RNNOISE_FRAME
    if (this.outputFill !== OUTPUT_FRAME) return
    this.outputFill = 0

    let sum = 0
    for (let j = 0; j < this.output.length; j++) sum += this.output[j] * this.output[j]
    const pcm = this.output.slice()
    this.port.postMessage(
      { pcm: pcm.buffer, rms: Math.sqrt(sum / this.output.length) / 32768, channels: this.channels },
      [pcm.buffer],
    )
  }
}

registerProcessor('mesh-capture', MeshCaptureProcessor)
