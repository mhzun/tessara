/**
 * 局域网 / P2P 直连：两台设备在同一局域网（或能 NAT 打洞）时，用 WebRTC DataChannel 直接传密封帧。
 *
 * 握手（offer / answer / ICE 候选）经信令通道明文转发，信令节点只做转发、不落盘；DataChannel 里走的仍是
 * 与中继完全相同的密封帧（ECDH 派生密钥 + AES-256-GCM），所以直连不降低加密强度。
 * 两端都在同一局域网时 ICE 会选中本机地址候选对，流量不出路由器；否则选中映射地址（打洞成功）。
 * 对端是原生引擎时不用这条通道：引擎之间本来就是 UDP P2P。
 */
import { getConfig } from './api'
import type { LogFn } from './peer'

export type DirectState = 'off' | 'connecting' | 'open' | 'failed'

export interface DirectInfo {
  state: DirectState
  /** 选中的候选对两端都是本机地址：同一局域网内直连，流量不出路由器。 */
  lan: boolean
  /** 选中的候选对经过 TURN 服务器中转（打不通时由 TURN 走 UDP 转发）。 */
  turn: boolean
  /** 展示用的一行说明。 */
  detail: string
}

export interface DirectHandlers {
  log: LogFn
  /** 把握手消息交给信令发给对端。 */
  send: (message: Record<string, unknown>) => void
  /** 收到一个完整的密封帧（与中继帧同格式）。 */
  onFrame: (data: Uint8Array) => void
  onState: (info: DirectInfo) => void
}

/** 后端不可达时的内置默认值：都是国内实测可达的 STUN（Google 的在国内解析不了）。 */
const DEFAULT_ICE: RTCIceServer[] = [
  { urls: 'stun:stun.hitv.com:3478' },
  { urls: 'stun:stun.chat.bilibili.com:3478' },
  { urls: 'stun:stun.cloudflare.com:3478' },
]
/** 协商超时：HTTP 轮询信令时每一步都要等一个轮询周期，所以给得宽一些。 */
const OPEN_TIMEOUT_MS = 20000
const STATS_INTERVAL_MS = 2000

let iceCache: RTCIceServer[] | null = null
let iceLoading: Promise<RTCIceServer[]> | null = null

/** 读取后端下发的 STUN / TURN 列表（只读一次）；后端不可达时用内置默认值，局域网直连本身不依赖 STUN。 */
export function loadIceServers(): Promise<RTCIceServer[]> {
  if (!iceLoading) {
    iceLoading = getConfig()
      .then((config) => {
        const servers: RTCIceServer[] = [
          ...config.stun.map((server) => ({ urls: server.urls })),
          // TURN：打不通时由它走 UDP 转发，比 WebSocket（TCP）中继少了队头阻塞。
          ...config.turn.map((server) => ({ urls: server.urls, username: server.username, credential: server.credential })),
        ]
        iceCache = servers.length > 0 ? servers : DEFAULT_ICE
        return iceCache
      })
      .catch(() => {
        iceCache = DEFAULT_ICE
        return iceCache
      })
  }
  return iceLoading
}

function iceServers(): RTCIceServer[] {
  return iceCache ?? DEFAULT_ICE
}

/** host = 本机网卡地址，prflx = 从对端收到的包反推出来的地址；两者都不是映射地址。 */
function isLocalAddress(type: string): boolean {
  return type === 'host' || type === 'prflx'
}

function addressOf(candidate: Record<string, unknown>): string {
  const address = candidate.address ?? candidate.ip
  return typeof address === 'string' ? address : ''
}

export class DirectLink {
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private info: DirectInfo = { state: 'off', lan: false, turn: false, detail: '' }
  private remoteSet = false
  private readonly pending: RTCIceCandidateInit[] = []
  private timer: number | null = null
  private statsTimer: number | null = null
  private closed = false

  constructor(
    /** 让路的一端（客人）：两端同时发起 offer 时，由它回滚自己的、改答对端。 */
    private readonly polite: boolean,
    private readonly handlers: DirectHandlers,
  ) {}

  static supported(): boolean {
    return typeof RTCPeerConnection !== 'undefined' && typeof RTCDataChannel !== 'undefined'
  }

  /** DataChannel 已打开，可以直接发帧。 */
  get ready(): boolean {
    return !this.closed && this.channel !== null && this.channel.readyState === 'open'
  }

  get bufferedAmount(): number {
    return this.channel?.bufferedAmount ?? 0
  }

  state(): DirectInfo {
    return this.info
  }

  /** 发起协商（房主端）。 */
  async offer(): Promise<void> {
    if (this.closed || this.pc) return
    const pc = this.create()
    this.begin()
    try {
      this.attach(pc.createDataChannel('mesh', { ordered: true }))
      await pc.setLocalDescription(await pc.createOffer())
      this.signal({ t: 'rtc-offer', sdp: pc.localDescription })
    } catch (error) {
      this.fail(`发起直连失败：${String(error)}`)
    }
  }

  /** 处理对端经信令发来的握手消息。 */
  async handle(message: Record<string, unknown>): Promise<void> {
    if (this.closed) return
    const type = String(message.t ?? '')
    if (type === 'rtc-offer') await this.onOffer(message.sdp as RTCSessionDescriptionInit)
    else if (type === 'rtc-answer') await this.onAnswer(message.sdp as RTCSessionDescriptionInit)
    else if (type === 'rtc-ice') await this.onCandidate(message.cand as RTCIceCandidateInit)
  }

  send(frame: Uint8Array<ArrayBuffer>): boolean {
    const channel = this.channel
    if (!channel || channel.readyState !== 'open') return false
    try {
      channel.send(frame)
      return true
    } catch {
      return false
    }
  }

  close(): void {
    this.closed = true
    this.teardown()
    this.info = { state: 'off', lan: false, turn: false, detail: '' }
  }

  /* ── 握手 ─────────────────────────────────────────────────────────────── */

  private async onOffer(sdp: RTCSessionDescriptionInit): Promise<void> {
    if (!sdp || typeof sdp.sdp !== 'string' || this.ready) return
    if (this.pc && (this.info.state === 'failed' || this.pc.connectionState === 'failed' || this.pc.connectionState === 'closed')) {
      this.teardown()
    }
    let pc = this.pc
    if (pc && pc.signalingState === 'have-local-offer') {
      // 两端同时发起了 offer：不礼貌的一端继续用自己那份，礼貌的一端回滚后改答对端。
      if (!this.polite) return
      try {
        await pc.setLocalDescription({ type: 'rollback' })
      } catch {
        // 回滚不了就按新协商处理
      }
    }
    if (!pc) pc = this.create()
    this.begin()
    try {
      await pc.setRemoteDescription(sdp)
      this.remoteSet = true
      await this.flush()
      await pc.setLocalDescription(await pc.createAnswer())
      this.signal({ t: 'rtc-answer', sdp: pc.localDescription })
    } catch (error) {
      this.fail(`应答直连失败：${String(error)}`)
    }
  }

  private async onAnswer(sdp: RTCSessionDescriptionInit): Promise<void> {
    const pc = this.pc
    if (!pc || !sdp || typeof sdp.sdp !== 'string' || pc.signalingState !== 'have-local-offer') return
    try {
      await pc.setRemoteDescription(sdp)
      this.remoteSet = true
      await this.flush()
    } catch (error) {
      this.fail(`直连应答无效：${String(error)}`)
    }
  }

  private async onCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!candidate || typeof candidate.candidate !== 'string') return
    if (!this.pc || !this.remoteSet) {
      this.pending.push(candidate)
      return
    }
    try {
      await this.pc.addIceCandidate(candidate)
    } catch {
      // 过期的候选（比如对端已经重新协商）直接忽略。
    }
  }

  private async flush(): Promise<void> {
    const pc = this.pc
    if (!pc) return
    while (this.pending.length > 0) {
      const candidate = this.pending.shift()
      if (!candidate) continue
      try {
        await pc.addIceCandidate(candidate)
      } catch {
        // 同上
      }
    }
  }

  /* ── 连接 ─────────────────────────────────────────────────────────────── */

  private create(): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: iceServers() })
    this.pc = pc
    pc.onicecandidate = (event) => {
      if (event.candidate) this.signal({ t: 'rtc-ice', cand: event.candidate.toJSON() })
    }
    pc.ondatachannel = (event) => this.attach(event.channel)
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') this.fail('直连不可达（NAT 或防火墙拦截）')
      else if (pc.connectionState === 'closed') this.fail('直连通道已关闭')
    }
    return pc
  }

  private attach(channel: RTCDataChannel): void {
    this.channel = channel
    channel.binaryType = 'arraybuffer'
    channel.onopen = () => {
      if (this.closed) return
      this.clearTimer()
      this.setInfo({ state: 'open', lan: false, turn: false, detail: '直连已建立' })
      this.watch()
    }
    channel.onclose = () => this.fail('直连通道已关闭')
    channel.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) this.handlers.onFrame(new Uint8Array(event.data))
    }
  }

  private begin(): void {
    this.setInfo({ state: 'connecting', lan: false, turn: false, detail: '正在协商直连' })
    this.clearTimer()
    this.timer = window.setTimeout(() => this.fail('直连协商超时'), OPEN_TIMEOUT_MS)
  }

  private fail(reason: string): void {
    if (this.closed || this.info.state === 'failed') return
    this.teardown()
    this.setInfo({ state: 'failed', lan: false, turn: false, detail: reason })
  }

  private teardown(): void {
    this.clearTimer()
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer)
    this.statsTimer = null
    this.remoteSet = false
    this.pending.length = 0

    const channel = this.channel
    this.channel = null
    if (channel) {
      channel.onopen = null
      channel.onclose = null
      channel.onmessage = null
      try {
        channel.close()
      } catch {
        // 已经关了
      }
    }

    const pc = this.pc
    this.pc = null
    if (pc) {
      pc.onicecandidate = null
      pc.ondatachannel = null
      pc.onconnectionstatechange = null
      try {
        pc.close()
      } catch {
        // 已经关了
      }
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
  }

  private signal(message: Record<string, unknown>): void {
    this.handlers.send(message)
  }

  private setInfo(info: DirectInfo): void {
    this.info = info
    this.handlers.onState(info)
  }

  /* ── 候选对判定 ───────────────────────────────────────────────────────── */

  /** 通道打开后定时查选中的候选对，判断是不是局域网直连，并给出两端地址。 */
  private watch(): void {
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer)
    const probe = () => void this.classify()
    probe()
    this.statsTimer = window.setInterval(probe, STATS_INTERVAL_MS)
  }

  private async classify(): Promise<void> {
    const pc = this.pc
    if (!pc || this.closed || this.info.state !== 'open') return
    try {
      const report = await pc.getStats()
      const candidates = new Map<string, Record<string, unknown>>()
      let pair: Record<string, unknown> | undefined
      report.forEach((entry) => {
        const item = entry as Record<string, unknown>
        if (item.type === 'local-candidate' || item.type === 'remote-candidate') {
          candidates.set(String(item.id), item)
        } else if (item.type === 'transport' && item.selectedCandidatePairId) {
          pair = report.get(String(item.selectedCandidatePairId)) as Record<string, unknown> | undefined
        }
      })
      if (!pair) {
        report.forEach((entry) => {
          const item = entry as Record<string, unknown>
          if (item.type === 'candidate-pair' && item.state === 'succeeded' && item.nominated) pair = item
        })
      }
      if (!pair) return

      const local = candidates.get(String(pair.localCandidateId))
      const remote = candidates.get(String(pair.remoteCandidateId))
      if (!local || !remote) return
      const localType = String(local.candidateType ?? '')
      const remoteType = String(remote.candidateType ?? '')
      const lan = isLocalAddress(localType) && isLocalAddress(remoteType)
      const turn = localType === 'relay' || remoteType === 'relay'
      const label = turn ? 'TURN 中继' : lan ? '局域网直连' : 'P2P 直连'
      const from = addressOf(local)
      const to = addressOf(remote)
      const detail = from && to ? `${label} · ${from} ↔ ${to}` : label
      if (detail === this.info.detail && lan === this.info.lan && turn === this.info.turn) return
      this.setInfo({ state: 'open', lan, turn, detail })
    } catch {
      // 统计读不到就保持上一份
    }
  }
}
