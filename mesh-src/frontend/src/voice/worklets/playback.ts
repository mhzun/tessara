/**
 * 播放 worklet：一秒容量的立体声环形缓冲 + 自适应抖动缓冲。
 * 目标延迟由播放端按「欠载」自己调整：连续播放时缓冲被抽干（说明网络有抖动或停顿）就把目标延迟
 * 加 25 ms 并等缓冲重新攒够再播；稳定播放 10 秒没有欠载再慢慢减 5 ms 收回来。
 * 欠载的瞬间用上一帧采样指数衰减顶上，不直接跳到静音，避免「咔哒」声与突兀的断音。
 * 输出增益由主线程通过 { type: 'gain' } 消息给（语音音量 / 闭麦）。
 */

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
declare const sampleRate: number

const RING_SLOTS = 48000 * 2
const LEVEL_FRAMES = 2400
/** 抖动缓冲目标延迟的范围（毫秒）：太小会被迟到帧打断，太大就明显延迟。 */
const MIN_DELAY_MS = 50
const MAX_DELAY_MS = 350
const INITIAL_DELAY_MS = 110
/** 每次欠载把目标延迟加这么多，先换掉断续再谈延迟。 */
const BOOST_MS = 25
/** 连续稳定播放这么久才允许把目标延迟降一档。 */
const DECAY_INTERVAL_FRAMES = 48000 * 10
const DECAY_STEP_MS = 5
/** 欠载掩盖：上一帧采样每次 SAMPLE 衰减一点（约 20 ms 掉到 38%，80 ms 掉到 2%）。 */
const CONCEAL_DECAY = 0.999

class MeshPlaybackProcessor extends AudioWorkletProcessor {
  private readonly ring = new Float32Array(RING_SLOTS)
  private read = 0
  private size = 0
  private primed = false
  private gain = 1
  private sum = 0
  private counted = 0
  private outputFrames = 0
  /** 当前目标延迟（毫秒）与对应的环形缓冲槽位数（立体声交织）。 */
  private delayMs = INITIAL_DELAY_MS
  private delaySlots = Math.round((INITIAL_DELAY_MS / 1000) * sampleRate) * 2
  private underruns = 0
  private stableFrames = 0
  private starved = 0
  private lastLeft = 0
  private lastRight = 0

  constructor() {
    super()
    this.port.onmessage = (event) => {
      const data = event.data as { pcm?: ArrayBuffer | Float32Array; type?: string; value?: number } | null
      if (data?.type === 'gain') {
        this.gain = Math.max(0, Math.min(1, Number(data.value) || 0))
        return
      }

      // 主线程把 ArrayBuffer 转移过来，到这里时还没有类型。
      const raw = data?.pcm
      const pcm = raw instanceof ArrayBuffer ? new Float32Array(raw) : raw
      if (!pcm) return
      if (this.size + pcm.length > RING_SLOTS) return // 消费端落后：丢掉最新的一块
      let write = (this.read + this.size) % RING_SLOTS
      for (let i = 0; i < pcm.length; i++) {
        this.ring[write] = pcm[i]
        write = (write + 1) % RING_SLOTS
      }
      this.size += pcm.length
    }
  }

  private setDelay(ms: number): void {
    this.delayMs = Math.max(MIN_DELAY_MS, Math.min(MAX_DELAY_MS, ms))
    this.delaySlots = Math.round((this.delayMs / 1000) * sampleRate) * 2
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const left = outputs[0][0]
    const right = outputs[0][1] ?? outputs[0][0]
    if (!left) return true
    const block = left.length

    if (!this.primed) {
      if (this.size >= this.delaySlots) {
        this.primed = true
        this.starved = 0
        this.stableFrames = 0
      }
    }

    if (!this.primed) {
      left.fill(0)
      if (right !== left) right.fill(0)
    } else {
      for (let i = 0; i < block; i++) {
        if (this.size >= 2) {
          const l = this.ring[this.read]
          const r = this.ring[(this.read + 1) % RING_SLOTS]
          left[i] = l * this.gain
          right[i] = r * this.gain
          this.read = (this.read + 2) % RING_SLOTS
          this.size -= 2
          this.sum += l * l
          this.lastLeft = l
          this.lastRight = r
          this.starved = 0
        } else {
          // 缓冲被抽干：计一次欠载、抬高目标延迟，并改用上一帧采样淡出顶上，等重新攒够再播。
          if (this.starved === 0) {
            this.underruns += 1
            this.stableFrames = 0
            if (this.delayMs < MAX_DELAY_MS) this.setDelay(this.delayMs + BOOST_MS)
            this.primed = false
          }
          this.lastLeft *= CONCEAL_DECAY
          this.lastRight *= CONCEAL_DECAY
          left[i] = this.lastLeft * this.gain
          right[i] = this.lastRight * this.gain
          this.starved += 1
        }
      }

      if (this.primed) {
        this.stableFrames += block
        if (this.stableFrames >= DECAY_INTERVAL_FRAMES) {
          if (this.delayMs > MIN_DELAY_MS) this.setDelay(this.delayMs - DECAY_STEP_MS)
          this.stableFrames = 0
        }
      }
    }

    this.counted += block
    this.outputFrames += block
    if (this.counted >= LEVEL_FRAMES) {
      this.port.postMessage({
        level: Math.sqrt(this.sum / this.counted),
        frames: this.outputFrames,
        underruns: this.underruns,
        delayMs: this.delayMs,
        bufferedMs: Math.round((this.size / 2 / sampleRate) * 1000),
      })
      this.sum = 0
      this.counted = 0
    }

    return true
  }
}

registerProcessor('mesh-playback', MeshPlaybackProcessor)
