/**
 * 浏览器侧的一个端：信令（hello 里带 ECDH 公钥）→ 密钥协商 → WebSocket 中继 → 密封帧。
 * 音频、隧道与控制帧都从这里走；对端的原生引擎（MeshEngine.MeshNode）说的是同一套协议。
 *
 * 两条传输通道：WebSocket 中继（握手完成后即可用）与 WebRTC 直连（两端都在同一局域网时建立，
 * 建立后发送优先走它）。两条通道里流的都是同一套密封帧，接收端不区分来源。
 *
 * 控制帧（FRAME_CTRL，密封后）里除既有的隧道开关外，这一轮补了：
 *   ping / pong      链路 RTT
 *   profile          对端昵称、自定义头像、头像色、设备名（只用于显示）
 *   chat / chat-ack  房间聊天
 *   voice            对端麦克风静音状态
 */
import { desktop } from '../desktop/bridge'
import { getConfig, type PathKind, type PeerInfo } from './api'
import { MeshCrypto, exportPublicKey, generateKeyPair, importPublicKey } from './crypto'
import { DirectLink, loadIceServers, type DirectHandlers, type DirectInfo } from './direct'
import { FRAME_CTRL, unwrapRelay, wrapRelay } from './framing'
import { RelayClient, type RelayKind } from './relay'
import { SignalingClient, type RelayPreference, type SignalingKind } from './signaling'

export type LogFn = (level: 'info' | 'warn' | 'error', message: string) => void

export interface LinkState {
  phase: 'connecting' | 'ready' | 'error'
  error: string
  path: PathKind
  pathDetail: string
  signaling: SignalingKind
  signalingConnected: boolean
  relay: RelayKind
  relayConnected: boolean
  role: 'host' | 'guest'
  remotePeerId: string
  /** 链路 RTT（毫秒），0 表示还没有测到。 */
  rtt: number
  e2ee: boolean
  /** 局域网 / P2P 直连（WebRTC DataChannel）的状态。 */
  direct: DirectInfo
  /** 链路 RTT 的两段：本机到中继、对端到中继（毫秒，0 表示还没测到）。 */
  hop: { local: number; remote: number }
}

export interface LocalProfile {
  userId: string
  name: string
  color: string
  device: string
  /** 自定义头像（data URL）；为空时对端用昵称首字 + 颜色。 */
  avatar?: string | null
}

export interface RemoteProfile {
  userId: string
  name: string
  color: string
  device: string
  /** 对端的自定义头像（data URL）；为空时用昵称首字 + 颜色。 */
  avatar: string | null
  /** 原生引擎端（mesh-peer）没有 userId，用它区分「浏览器」与「引擎」。 */
  engine: boolean
}

export interface PeerHandlers {
  log: LogFn
  onPeers: (peers: PeerInfo[]) => void
  onFrame: (kind: number, body: Uint8Array) => void
  onCtrl: (message: Record<string, unknown>) => void
  onLink: (state: LinkState) => void
  /** 累计收发的中继字节数（界面每秒采样一次算吞吐）。 */
  onTraffic: (up: number, down: number) => void
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const RELAY_GRACE_MS = 3000
const KEEPALIVE_MS = 2000
const PING_MS = 2000
const LINK_TIMEOUT_MS = 30000
/** 对端每 2 秒至少有一帧（保活或 ping 的应答）；这么久一帧都没收到就按断线处理。 */
const STALE_MS = 12000
/** 测「本机到中继」往返的间隔。 */
const HOP_MS = 10000
/** 头像只接受图片 data URL，且不超过这个长度（约 48 KB），免得坏帧或超大负载塞进内存。 */
const AVATAR_MAX_CHARS = 48 * 1024

function readAvatar(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('data:image/') && value.length <= AVATAR_MAX_CHARS ? value : null
}
/** 对端的档案迟迟不来（比如旧版本）时，等这么久照样试一次直连。 */
const DIRECT_DELAY_MS = 6000
const DIRECT_OFF: DirectInfo = { state: 'off', lan: false, turn: false, detail: '' }

export class BrowserPeer {
  readonly signaling: SignalingClient
  readonly relay: RelayClient

  public role: 'host' | 'guest' = 'guest'
  public remotePeerId = ''
  public linkReady = false
  public rtt = 0
  public bytesUp = 0
  public bytesDown = 0
  public remoteProfile: RemoteProfile | null = null
  /** 帧计数：sealed 已密封发送，opened 已解密，dropped 解不开。 */
  readonly frames = { sealed: 0, opened: 0, dropped: 0 }

  private keys: CryptoKeyPair | null = null
  private publicKey = ''
  private peerKey = ''
  private crypto: MeshCrypto | null = null
  private derivation = 0
  private lastHello = 0
  private relayOpenedAt = 0
  private keepalive: number | null = null
  private helloTimer: number | null = null
  private pingTimer: number | null = null
  private receiveChain: Promise<void> = Promise.resolve()
  private ready: (() => void) | null = null
  private failed: ((error: Error) => void) | null = null
  private linkTimer: number | null = null
  private stopped = false
  private profile: LocalProfile | null = null
  private direct: DirectLink | null = null
  private directInfo: DirectInfo = DIRECT_OFF
  private directTimer: number | null = null
  /** 原生 UDP 通道（安卓）：本端候选、对端候选、已打通的远端地址与打洞计时。 */
  private udpOpen = false
  private udpCandidates: { ip: string; port: number }[] = []
  private peerCandidates: { ip: string; port: number }[] = []
  private udpRemote: { ip: string; port: number } | null = null
  private punchTimer: number | null = null
  /** 最近一次经 UDP 收到对端帧的时间，以及 UDP 存活性检查的计时。 */
  private lastUdpInboundAt = 0
  private udpTimer: number | null = null
  /** 链路就绪之后中继与直连都断了：密钥还在，但已经没有通道可用。 */
  private lost = false
  /** 存活性看门狗与最后一次收到对端帧的时间。 */
  private watchdog: number | null = null
  private lastInboundAt = 0
  /** 只断了一条通道时（信令或中继）各自的重连计时与次数。 */
  private readonly retries: Record<'signaling' | 'relay', { timer: number | null; count: number }> = {
    signaling: { timer: null, count: 0 },
    relay: { timer: null, count: 0 },
  }
  /** 本机到中继、对端到中继的往返（毫秒）。 */
  private hopRtt = 0
  private peerHopRtt = 0
  private readonly hopSamples: number[] = []
  private hopTimer: number | null = null
  private readonly onVisibility = () => {
    if (document.visibilityState === 'visible') this.checkLiveness()
  }

  constructor(
    readonly roomCode: string,
    readonly peerId: string,
    private readonly handlers: PeerHandlers,
    preference: RelayPreference = 'auto',
    role: 'host' | 'guest' | null = null,
  ) {
    this.signaling = new SignalingClient(roomCode, peerId, preference, role)
    this.relay = new RelayClient(roomCode, peerId, preference, role)
  }

  /** 现在有没有可用的发送通道：直连优先，其次中继。 */
  get canSend(): boolean {
    if (this.stopped) return false
    return this.udpRemote !== null || this.direct?.ready === true || this.relay.connected
  }

  /** 当前发送通道的排队字节数。 */
  get bufferedAmount(): number {
    return this.direct?.ready ? this.direct.bufferedAmount : this.relay.bufferedAmount
  }

  /** 端到端密钥派生完成且中继或直连可用时兑现；对端无应答或两条通道都不可达时拒绝。 */
  async start(): Promise<void> {
    this.keys = await generateKeyPair()
    this.publicKey = await exportPublicKey(this.keys.publicKey)
    void loadIceServers()
    // 生成密钥期间就被停掉了（用户立刻退房）：不要再把连接建起来。
    if (this.stopped) throw new Error('链路已停止')

    // 安卓：打开原生 UDP 通道并收集候选地址（STUN 探测要在收包循环开始之前做完）。
    await this.openUdp()

    this.signaling.onOpen = () => {
      this.handlers.log('info', `信令已连接：${this.signaling.url}（${this.signaling.kind.toUpperCase()}）`)
      this.sendHello()
      this.emitLink()
    }
    this.signaling.onClose = (reason) => {
      this.handlers.log('warn', `信令断开：${reason}`)
      if (reason.includes('unreachable')) this.fail(new Error('信令不可达（WebSocket 与 HTTP 轮询都失败）'))
      // 链路已经就绪时信令单独掉线（中继还在）：自己把它接回来，免得名册与握手消息断流。
      if (this.linkReady && !this.lost) this.scheduleRetry('signaling')
      this.emitLink()
    }
    this.signaling.onMessage = (message) => this.onSignal(message)

    this.relay.onOpen = () => {
      this.relayOpenedAt = performance.now()
      this.retries.relay.count = 0
      this.handlers.log('info', `中继已连接：${this.relay.url}（${this.relay.kind.toUpperCase()}）`)
      window.setTimeout(() => this.checkReady(), RELAY_GRACE_MS)
      this.checkReady()
      this.emitLink()
    }
    this.relay.onClose = (reason) => {
      this.handlers.log('warn', `中继断开：${reason}`)
      if (reason.includes('unreachable')) this.fail(new Error('中继不可达（Cloudflare 与自建都失败）'))
      // 直连还在时中继只是兜底：接回来；直连也没了就由会话层整体重连。
      if (this.linkReady && !this.lost && this.direct?.ready === true) this.scheduleRetry('relay')
      this.recheck()
    }
    this.relay.onText = () => {
      this.lastInboundAt = performance.now()
      this.checkReady()
      this.emitLink()
    }
    // 解密是异步的，所以帧严格按到达顺序处理。
    this.relay.onBinary = (data) => {
      this.lastInboundAt = performance.now()
      this.bytesDown += data.length
      this.handlers.onTraffic(this.bytesUp, this.bytesDown)
      this.receiveChain = this.receiveChain.then(() => this.onRelayFrame(data)).catch(() => undefined)
    }

    const linked = new Promise<void>((resolve, reject) => {
      this.ready = resolve
      this.failed = reject
    })

    this.signaling.connect()
    this.relay.connect()
    // hello 可能丢（比如对端正好在自己的限流窗口里应答），所以在对端公钥到手前持续重发。
    this.helloTimer = window.setInterval(() => {
      if (!this.peerKey) this.sendHello()
    }, 2000)
    await linked
  }

  /**
   * 链路超时的计时只在对端在场时开始：一个人先到、等对端进来不算失败，界面停在「等待对端」。
   * 对端进来之后 30 秒内还没完成密钥协商或中继就绪，才判失败。
   */
  private armTimeout(): void {
    if (this.linkTimer !== null || this.linkReady || this.stopped) return
    this.linkTimer = window.setTimeout(() => {
      this.linkTimer = null
      if (this.linkReady || this.stopped) return
      this.fail(new Error('链路超时：30 秒内没有完成密钥协商或中继未就绪'))
    }, LINK_TIMEOUT_MS)
  }

  private disarmTimeout(): void {
    if (this.linkTimer === null) return
    window.clearTimeout(this.linkTimer)
    this.linkTimer = null
  }

  /** 链路就绪后把本机昵称/头像/头像色/设备名告诉对端。 */
  setProfile(profile: LocalProfile): void {
    this.profile = profile
    if (this.linkReady) void this.sendCtrl({ t: 'profile', ...profile })
  }

  /** 发送一条端到端加密的控制消息。 */
  async sendCtrl(message: unknown): Promise<boolean> {
    return this.sendFrame(FRAME_CTRL, encoder.encode(JSON.stringify(message)))
  }

  async sendFrame(kind: number, body: Uint8Array): Promise<boolean> {
    const crypto = this.crypto
    if (!crypto || this.stopped) return false
    const direct = this.direct
    const viaDirect = direct?.ready === true
    const udp = this.udpRemote
    if (!udp && !viaDirect && !this.relay.connected) return false

    const sealed = await this.sealFrame(kind, body)
    if (!sealed) return false
    this.frames.sealed++

    // 原生 UDP：直接发密封帧（与引擎一致，不带中继帧头）。
    if (udp) {
      this.bytesUp += sealed.length
      void desktop.udpSend(sealed, udp.ip, udp.port)
      return true
    }

    const frame = wrapRelay(kind, sealed)
    this.bytesUp += frame.length
    if (viaDirect) return direct.send(frame)
    this.relay.send(frame)
    return true
  }

  stop(): void {
    this.stopped = true
    this.disarmTimeout()
    this.stopWatchdog()
    this.clearRetry('signaling')
    this.clearRetry('relay')
    if (this.keepalive !== null) window.clearInterval(this.keepalive)
    this.keepalive = null
    if (this.helloTimer !== null) window.clearInterval(this.helloTimer)
    this.helloTimer = null
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer)
    this.pingTimer = null
    if (this.hopTimer !== null) window.clearInterval(this.hopTimer)
    this.hopTimer = null
    if (this.udpTimer !== null) window.clearInterval(this.udpTimer)
    this.udpTimer = null
    this.dropDirect()
    this.closeUdp()
    this.signaling.close()
    this.relay.close()
    this.linkReady = false
    this.lost = false
    // 还在等链路就绪（等对端）就被停掉：让 start() 立刻返回，不留一个永远不结算的等待。
    const failed = this.failed
    this.ready = null
    this.failed = null
    failed?.(new Error('链路已停止'))
  }

  linkState(): LinkState {
    const directOpen = this.direct?.ready === true
    const phase = this.linkReady ? (this.lost ? 'error' : 'ready') : this.stopped ? 'error' : 'connecting'
    return {
      phase,
      error: this.lost ? '中继与直连都已断开' : '',
      path: !this.linkReady
        ? 'None'
        : this.udpRemote
          ? 'P2P'
          : directOpen
            ? this.directInfo.turn
              ? 'Relay(TURN)'
              : 'P2P'
            : this.relay.kind === 'cf'
              ? 'Relay(CF)'
              : 'Relay(Self)',
      pathDetail: this.udpRemote ? `udp://${this.udpRemote.ip}:${this.udpRemote.port}` : directOpen ? this.directInfo.detail : this.relay.url,
      signaling: this.signaling.kind,
      signalingConnected: this.signaling.connected,
      relay: this.relay.kind,
      relayConnected: this.relay.connected,
      role: this.role,
      remotePeerId: this.remotePeerId,
      rtt: this.rtt,
      e2ee: this.crypto !== null,
      direct: this.directInfo,
      hop: { local: Math.round(this.hopRtt), remote: Math.round(this.peerHopRtt) },
    }
  }

  private emitLink(): void {
    this.handlers.onLink(this.linkState())
  }

  private onSignal(message: Record<string, unknown>): void {
    const type = String(message.t ?? '')
    switch (type) {
      case 'joined':
      case 'peer-joined':
      case 'peer-left':
      case 'pong':
      case 'roster':
        // 只有 `joined` 带的是自己的角色；其余消息带的是名册（以及刚加入者的角色），不能当成自己的。
        if (type === 'joined' && typeof message.role === 'string') {
          this.role = message.role === 'host' ? 'host' : 'guest'
        }
        this.applyRoster(message)
        if (type === 'joined' || type === 'peer-joined') this.sendHello()
        this.emitLink()
        break
      case 'hello':
        this.armTimeout()
        if (typeof message.peer === 'string') this.remotePeerId = message.peer
        // 对端换了密钥（它重连了）：重新派生，否则它发来的帧全部解不开；旧的那条直连通道也随之作废。
        if (typeof message.pub === 'string' && message.pub !== this.peerKey) {
          this.peerKey = message.pub
          this.dropDirect()
          void this.derive()
        }
        // 对端报的候选地址（引擎与安卓壳会带；浏览器端为空）。relay 为真的是 TURN 中转地址，打洞不用它。
        if (Array.isArray(message.cands)) {
          this.peerCandidates = message.cands
            .filter(
              (item): item is { ip: string; port: number } =>
                typeof item?.ip === 'string' && typeof item?.port === 'number' && item.port > 0 && item.relay !== true,
            )
            .map((item) => ({ ip: item.ip, port: item.port }))
        }
        this.sendHello()
        this.kickUdp()
        break
      case 'ctrl':
        // 引擎经信令明文通告路径（仅用于显示，不参与任何开关）。
        this.handlers.onCtrl({ ...message, via: 'signaling' })
        break
      case 'rtc-offer':
      case 'rtc-answer':
      case 'rtc-ice': {
        const from = String(message.from ?? '')
        if (this.remotePeerId && from && from !== this.remotePeerId) return
        void this.acceptDirect(message)
        break
      }
      default:
        break
    }
  }

  private applyRoster(message: Record<string, unknown>): void {
    const peers = (message.peers as PeerInfo[] | undefined) ?? []
    this.handlers.log('info', `名册（${String(message.t)}）：${peers.map((peer) => `${peer.peerId}/${peer.role}`).join('、') || '空'}`)
    this.handlers.onPeers(peers)

    const others = peers.filter((peer) => peer.peerId !== this.peerId)
    if (others.length === 0) {
      this.disarmTimeout()
      // 房间里只剩本端：对端离开后链路与密钥都作废，本端升为房主，等新对端进来时按房主方向派生。
      if (this.linkReady || this.crypto) {
        this.linkReady = false
        this.lost = false
        this.crypto = null
        this.peerKey = ''
        this.remoteProfile = null
        this.stopWatchdog()
        if (this.keepalive !== null) window.clearInterval(this.keepalive)
        if (this.pingTimer !== null) window.clearInterval(this.pingTimer)
        if (this.hopTimer !== null) window.clearInterval(this.hopTimer)
        this.keepalive = null
        this.pingTimer = null
        this.hopTimer = null
        this.dropDirect()
      }
      if (this.role !== 'host') {
        this.role = 'host'
        this.handlers.log('info', '房间里只剩本端：升为房主')
      }
      return
    }

    this.armTimeout()
    // 服务器把先到者定为 host。若房间里另有 host（例如后加入的原生引擎），本页降级为 guest 并重新派生方向密钥。
    const otherHost = others.some((peer) => peer.role === 'host')
    if (otherHost && this.role === 'host') {
      this.role = 'guest'
      this.handlers.log('info', '房间里已有房主：本端降级为 guest')
      void this.derive()
    }
  }

  private sendHello(): void {
    if (!this.signaling.connected || !this.publicKey) return
    const now = performance.now()
    if (now - this.lastHello < 500) return
    this.lastHello = now
    this.signaling.send({
      t: 'hello',
      peer: this.peerId,
      role: this.role,
      pub: this.publicKey,
      // 有原生 UDP 就报候选地址（对端据此打洞）；否则对端只能经中继找到它。
      cands: this.udpOpen ? this.udpCandidates : [],
      relay: !this.udpOpen,
    })
  }

  private async derive(): Promise<void> {
    if (!this.keys || !this.peerKey) return
    const generation = ++this.derivation
    try {
      const peerKey = await importPublicKey(this.peerKey)
      const crypto = await MeshCrypto.create(this.keys.privateKey, peerKey, this.roomCode, this.role === 'host')
      if (generation !== this.derivation) return
      this.crypto = crypto
      this.handlers.log('info', `端到端加密就绪（${this.role}，ECDH-P256 + HKDF-SHA256 + AES-256-GCM）`)
      this.kickUdp()
      this.checkReady()
      this.emitLink()
    } catch (error) {
      this.handlers.log('error', `密钥协商失败：${String(error)}`)
    }
  }

  private checkReady(): void {
    if (this.linkReady || !this.crypto || this.stopped) return
    const directOpen = this.direct?.ready === true
    if (!this.relay.connected && !directOpen) return
    // 对端还没挂到同一个房间时中继会丢帧，所以留一小段宽限期等 Durable Object 的通告。
    if (this.relay.connected && !this.relay.peerPresent && performance.now() - this.relayOpenedAt < RELAY_GRACE_MS) return

    this.linkReady = true
    this.lost = false
    this.disarmTimeout()
    this.handlers.log('info', `链路就绪：中继 ${this.relay.kind.toUpperCase()}，对端 ${this.remotePeerId || '未知'}`)
    this.keepalive = window.setInterval(() => {
      void this.sendFrame(FRAME_CTRL, encoder.encode('KEEPALIVE'))
      // UDP 打通之后中继仍是兜底：保活帧两条路都发一条，UDP 中途断了也不会被当成链路静默。
      if (this.udpRemote && this.relay.connected) void this.sendViaRelay(FRAME_CTRL, encoder.encode('KEEPALIVE'))
    }, KEEPALIVE_MS)
    if (this.udpTimer === null) this.udpTimer = window.setInterval(() => this.checkUdp(), 3000)
    this.pingTimer = window.setInterval(() => {
      void this.sendCtrl({ t: 'ping', at: performance.now(), up: Math.round(this.hopRtt) })
      // 对端先发来的档案帧可能因为本端密钥还没就绪而被丢掉，所以没收到之前持续补发。
      if (!this.remoteProfile && this.profile) void this.sendCtrl({ t: 'profile', ...this.profile })
    }, PING_MS)
    this.hopTimer = window.setInterval(() => this.measureHop(), HOP_MS)
    this.measureHop()
    this.startWatchdog()
    if (this.profile) void this.sendCtrl({ t: 'profile', ...this.profile })
    this.emitLink()
    this.ready?.()
    this.ready = null
    this.kickUdp()
    this.kickDirect()
  }

  /** 中继或直连的通断变化之后复查：两条通道都没了就算链路断开。 */
  private recheck(): void {
    if (!this.linkReady || this.stopped) return
    this.lost = !this.relay.connected && this.direct?.ready !== true && this.udpRemote === null
    if (this.lost) this.stopWatchdog()
    this.emitLink()
  }

  /* ── 存活性 ───────────────────────────────────────────────────────────── */

  /**
   * 链路就绪后对端每 2 秒至少有一帧；这么久一帧都没收到，说明对端页面被冻结、换了网络
   * （旧连接成了黑洞，浏览器不会自己发现）或者中继已经不再转发。标记为断开，交给会话层重连。
   */
  private startWatchdog(): void {
    this.stopWatchdog()
    this.lastInboundAt = performance.now()
    this.watchdog = window.setInterval(() => this.checkLiveness(), STALE_MS / 4)
    document.addEventListener('visibilitychange', this.onVisibility)
  }

  private stopWatchdog(): void {
    if (this.watchdog !== null) window.clearInterval(this.watchdog)
    this.watchdog = null
    document.removeEventListener('visibilitychange', this.onVisibility)
  }

  private checkLiveness(): void {
    if (!this.linkReady || this.stopped || this.lost) return
    // 自己被切到后台时定时器本来就不准，回到前台的那一刻再查。
    if (document.visibilityState !== 'visible') return
    const silent = performance.now() - this.lastInboundAt
    if (silent < STALE_MS) return
    this.handlers.log('warn', `链路静默 ${Math.round(silent / 1000)} 秒：对端没有应答或网络已变，重新建立链路`)
    this.lost = true
    this.stopWatchdog()
    this.dropDirect()
    this.signaling.close()
    this.relay.close()
    this.emitLink()
  }

  /** 只断了一条通道时把它接回来：2、4、8 秒，之后每 30 秒一次，直到接上或整个链路重连。 */
  private scheduleRetry(kind: 'signaling' | 'relay'): void {
    const retry = this.retries[kind]
    if (retry.timer !== null || this.stopped) return
    const delay = retry.count < 3 ? 2000 * 2 ** retry.count : 30000
    retry.count++
    retry.timer = window.setTimeout(() => {
      retry.timer = null
      if (this.stopped || this.lost) return
      const client = kind === 'signaling' ? this.signaling : this.relay
      if (client.connected) return
      this.handlers.log('info', `${kind === 'signaling' ? '信令' : '中继'}重新连接（第 ${retry.count} 次）`)
      client.connect()
    }, delay)
  }

  private clearRetry(kind: 'signaling' | 'relay'): void {
    const retry = this.retries[kind]
    if (retry.timer !== null) window.clearTimeout(retry.timer)
    retry.timer = null
    retry.count = 0
  }

  /** 本机到中继的往返：对中继域名发一次 /healthz，取最近几次里最快的（第一次含建连，会偏慢）。 */
  private measureHop(): void {
    if (this.stopped) return
    let origin: string
    try {
      origin = new URL(this.relay.url.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:')).origin
    } catch {
      return
    }
    const started = performance.now()
    fetch(`${origin}/healthz`, { cache: 'no-store' })
      .then((response) => {
        if (!response.ok || this.stopped) return
        this.hopSamples.push(performance.now() - started)
        if (this.hopSamples.length > 4) this.hopSamples.shift()
        this.hopRtt = Math.min(...this.hopSamples)
      })
      .catch(() => undefined)
  }

  /* ── 原生 UDP（安卓） ─────────────────────────────────────────────────── */

  /** 打开原生 UDP 通道并收集候选地址；失败只记一行日志，链路照常走中继。 */
  private async openUdp(): Promise<void> {
    if (desktop.platform !== 'android' || this.stopped) return
    try {
      const port = await desktop.udpOpen()
      if (port <= 0) return
      const config = await getConfig().catch(() => null)
      const stun = config?.stun.map((server) => server.urls) ?? []
      this.udpCandidates = await desktop.udpCandidates(stun)
      desktop.onUdpFrame = (frame) => this.onUdpFrame(frame)
      await desktop.udpStart()
      this.udpOpen = true
      this.handlers.log('info', `原生 UDP 已就绪：${this.udpCandidates.length} 个候选地址`)
    } catch (error) {
      this.handlers.log('warn', `原生 UDP 不可用：${String(error)}`)
    }
  }

  private closeUdp(): void {
    if (!this.udpOpen) return
    this.udpOpen = false
    this.resetUdpPath()
    this.udpCandidates = []
    this.peerCandidates = []
    desktop.onUdpFrame = () => {}
    void desktop.udpClose().catch(() => undefined)
  }

  private resetUdpPath(): void {
    if (this.punchTimer !== null) window.clearTimeout(this.punchTimer)
    this.punchTimer = null
    this.udpRemote = null
  }

  /** UDP 路径的存活性：6 秒没收到 UDP 帧就退回中继，并重新打洞。 */
  private checkUdp(): void {
    if (this.stopped || !this.udpRemote || !this.linkReady || this.lost) return
    if (performance.now() - this.lastUdpInboundAt < 6000) return
    this.handlers.log('warn', 'UDP 直连 6 秒没有数据：退回中继并重新打洞')
    this.resetUdpPath()
    this.kickUdp()
    this.emitLink()
  }

  /** 不管当前走哪条通道，都经中继补发一帧（保活用）。 */
  private async sendViaRelay(kind: number, body: Uint8Array): Promise<void> {
    const sealed = await this.sealFrame(kind, body)
    if (!sealed || !this.relay.connected || this.stopped) return
    const frame = wrapRelay(kind, sealed)
    this.bytesUp += frame.length
    this.relay.send(frame)
  }

  /** 密封一帧（不带中继帧头）：原生 UDP 上跑的就是它。 */
  private async sealFrame(kind: number, body: Uint8Array): Promise<Uint8Array<ArrayBuffer> | null> {
    const crypto = this.crypto
    if (!crypto) return null
    const inner = new Uint8Array(1 + body.length)
    inner[0] = kind
    inner.set(body, 1)
    return crypto.seal(inner)
  }

  /**
   * 对端报了候选地址、本端有原生 UDP 且密钥已就绪：开始打洞。
   * 前 4 秒每 150 毫秒向每个候选发一个密封的 PUNCH 控制帧，之后每 1 秒补一帧，直到打通或满 30 秒。
   * （运营商对称 NAT 下，只有本端先打中对方、对方再按收到的来源地址回包才能通，所以窗口不能太短。）
   * 第一个能解开的回包会把链路提升为 P2P。
   */
  private kickUdp(): void {
    if (!this.udpOpen || !this.crypto || this.stopped || this.udpRemote || this.punchTimer !== null) return
    if (this.peerCandidates.length === 0) return
    const started = performance.now()
    const deadline = started + 30000
    const punch = () => {
      this.punchTimer = null
      if (this.stopped || this.udpRemote || !this.crypto || performance.now() > deadline) return
      for (const candidate of this.peerCandidates) {
        void this.sealFrame(FRAME_CTRL, encoder.encode('PUNCH')).then((sealed) => {
          if (sealed) void desktop.udpSend(sealed, candidate.ip, candidate.port)
        })
      }
      this.punchTimer = window.setTimeout(punch, performance.now() - started < 4000 ? 150 : 1000)
    }
    punch()
  }

  /* ── 直连 ─────────────────────────────────────────────────────────────── */

  /** 确认对端是浏览器后由房主发起直连；对端是原生引擎（它自己会 UDP 打洞）时不做。 */
  private kickDirect(): void {
    if (this.direct || this.stopped || !this.linkReady || !this.crypto) return
    if (this.remoteProfile) {
      if (this.remoteProfile.engine) return
      if (this.directTimer !== null) window.clearTimeout(this.directTimer)
      this.directTimer = null
      void this.startDirect()
      return
    }
    if (this.directTimer !== null) return
    this.directTimer = window.setTimeout(() => {
      this.directTimer = null
      if (!this.remoteProfile?.engine) void this.startDirect()
    }, DIRECT_DELAY_MS)
  }

  private async startDirect(): Promise<void> {
    if (this.direct || this.stopped || !this.linkReady || this.remoteProfile?.engine) return
    if (!DirectLink.supported()) {
      this.directInfo = { state: 'failed', lan: false, turn: false, detail: '此环境不支持 WebRTC' }
      this.handlers.log('warn', '直连不可用：此环境不支持 WebRTC')
      this.emitLink()
      return
    }
    await loadIceServers()
    if (this.direct || this.stopped || !this.linkReady) return
    const direct = new DirectLink(this.role !== 'host', this.directHandlers())
    this.direct = direct
    // 只有房主发起；客人等房主的 offer，收到时现建通道。
    if (this.role === 'host') await direct.offer()
  }

  private async acceptDirect(message: Record<string, unknown>): Promise<void> {
    if (this.stopped || this.remoteProfile?.engine || !DirectLink.supported()) return
    if (!this.direct) {
      await loadIceServers()
      if (this.stopped) return
      this.direct ??= new DirectLink(this.role !== 'host', this.directHandlers())
    }
    await this.direct.handle(message)
  }

  private directHandlers(): DirectHandlers {
    return {
      log: this.handlers.log,
      send: (message) => this.signaling.send({ ...message, to: this.remotePeerId || undefined }),
      onFrame: (data) => {
        this.lastInboundAt = performance.now()
        this.bytesDown += data.length
        this.handlers.onTraffic(this.bytesUp, this.bytesDown)
        // 与中继帧走同一条解密队列：两条通道可能交替到达。
        this.receiveChain = this.receiveChain.then(() => this.onRelayFrame(data)).catch(() => undefined)
      },
      onState: (info) => {
        this.directInfo = info
        this.handlers.log(info.state === 'failed' ? 'warn' : 'info', `直连：${info.detail}`)
        this.checkReady()
        this.recheck()
      },
    }
  }

  private dropDirect(): void {
    if (this.directTimer !== null) window.clearTimeout(this.directTimer)
    this.directTimer = null
    this.direct?.close()
    this.direct = null
    this.directInfo = DIRECT_OFF
    // 对端换了密钥或离开了房间：已打通的 UDP 路径也随之作废。
    this.resetUdpPath()
  }

  private fail(error: Error): void {
    this.disarmTimeout()
    const failed = this.failed
    this.failed = null
    failed?.(error)
  }

  private async onRelayFrame(data: Uint8Array): Promise<void> {
    const wrapped = unwrapRelay(data)
    const crypto = this.crypto
    if (!wrapped || !crypto) {
      this.frames.dropped++
      return
    }

    const inner = await crypto.open(wrapped.payload)
    if (!inner || inner.length < 1) {
      this.frames.dropped++
      return
    }

    this.frames.opened++
    this.deliver(inner)
  }

  /** 壳 → 页面：一个 UDP 数据报（已密封的帧，不带中继帧头）与它的来源地址。 */
  private onUdpFrame(frame: { data: Uint8Array; ip: string; port: number }): void {
    this.lastInboundAt = performance.now()
    this.lastUdpInboundAt = this.lastInboundAt
    this.bytesDown += frame.data.length
    this.handlers.onTraffic(this.bytesUp, this.bytesDown)
    // 与中继帧走同一条解密队列：两条通道可能交替到达。
    this.receiveChain = this.receiveChain.then(() => this.onUdpDatagram(frame)).catch(() => undefined)
  }

  private async onUdpDatagram(frame: { data: Uint8Array; ip: string; port: number }): Promise<void> {
    const crypto = this.crypto
    if (!crypto) return
    const inner = await crypto.open(frame.data)
    if (!inner || inner.length < 1) {
      this.frames.dropped++
      return
    }

    // 第一个能解开的 UDP 数据报把链路提升为 P2P（与引擎一致）：之后的发送都走这条通道。
    if (!this.udpRemote) {
      this.udpRemote = { ip: frame.ip, port: frame.port }
      this.handlers.log('info', `UDP 直连已建立：${frame.ip}:${frame.port}`)
      this.emitLink()
    }
    this.frames.opened++
    this.deliver(inner)
  }

  /** 帧已解密封：按类型交给会话层，或当作控制消息处理。 */
  private deliver(inner: Uint8Array): void {
    const kind = inner[0]
    const body = inner.subarray(1)
    if (kind !== FRAME_CTRL) {
      this.handlers.onFrame(kind, body)
      return
    }

    let message: Record<string, unknown>
    try {
      message = JSON.parse(decoder.decode(body)) as Record<string, unknown>
    } catch {
      return // "PUNCH" / "KEEPALIVE"
    }
    this.handleCtrl(message)
  }

  private handleCtrl(message: Record<string, unknown>): void {
    const type = String(message.t ?? '')
    switch (type) {
      case 'ping':
        void this.sendCtrl({ t: 'pong', at: message.at, up: Math.round(this.hopRtt) })
        return
      case 'pong': {
        const sentAt = Number(message.at)
        if (Number.isFinite(sentAt) && sentAt > 0) {
          const sample = performance.now() - sentAt
          this.rtt = this.rtt > 0 ? this.rtt * 0.7 + sample * 0.3 : sample
          const up = Number(message.up)
          if (Number.isFinite(up) && up > 0) this.peerHopRtt = up
          this.emitLink()
        }
        return
      }
      case 'profile':
        this.remoteProfile = {
          userId: String(message.userId ?? ''),
          name: String(message.name ?? '').slice(0, 16) || '对端',
          color: typeof message.color === 'string' && /^#[0-9a-f]{6}$/i.test(message.color) ? message.color : '#8b7bff',
          device: String(message.device ?? '').slice(0, 40),
          avatar: readAvatar(message.avatar),
          engine: message.engine === true || !message.userId,
        }
        // 回一份自己的（只回一次，避免来回弹）。原生引擎收到任何档案都会再回一份，所以不回它。
        if (this.profile && !this.remoteProfile.engine && message.reply !== true) void this.sendCtrl({ t: 'profile', ...this.profile, reply: true })
        this.handlers.onCtrl({ t: 'profile', profile: this.remoteProfile })
        this.kickDirect()
        return
      case 'chat':
        if (typeof message.id === 'string') void this.sendCtrl({ t: 'chat-ack', id: message.id })
        this.handlers.onCtrl(message)
        return
      default:
        this.handlers.onCtrl(message)
    }
  }
}
