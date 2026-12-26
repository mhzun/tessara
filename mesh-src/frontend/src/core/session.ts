/**
 * 一个房间会话：把链路（BrowserPeer）、语音（BrowserVoiceSession）、房间心跳、聊天、
 * 对端引擎隧道开关、端口映射与指标采样串在一起，并把快照推给状态仓库。
 */
import { clockTime, clockSeconds } from '../data/catalog'
import type { ChatMessage, DiagStep, Member, Port, Room } from '../data/types'
import { desktop } from '../desktop/bridge'
import { BrowserVoiceSession, type VoiceOptions } from '../voice/session'
import * as api from './api'
import { apiBase } from './config'
import { FRAME_AUDIO, FRAME_TUNNEL, packTunnel, unpackTunnel } from './framing'
import { log } from './log'
import { BrowserPeer, type LinkState, type LocalProfile, type RemoteProfile } from './peer'
import { initialOf, type Profile } from './profile'
import type { RelayPreference } from './signaling'
import type { EngineTunnel, SessionSnapshot, VoiceSnapshot } from './state'

export interface NoticeInput {
  title: string
  detail: string
  tone: 'good' | 'warn' | 'bad' | 'idle'
  action?:
    | { kind: 'join'; code: string }
    | { kind: 'accept'; userId: string; name: string }
    | { kind: 'route'; route: 'lobby' | 'room' | 'tunnel' | 'voice' | 'settings' }
}

export interface Meters {
  local: number
  remote: number
  up: number
  down: number
  speaking: boolean
}

export interface SessionConfig {
  code: string
  room: Room
  profile: Profile
  relay: RelayPreference
  voice: VoiceOptions
  /** 端口映射随时会变，按需读取。 */
  ports: () => Port[]
  onChange: (snapshot: SessionSnapshot) => void
  onMeters: (meters: Meters) => void
  onNotice: (notice: NoticeInput) => void
  onVoiceOptions: (options: VoiceOptions) => void
}

const IDLE_LINK: LinkState = {
  phase: 'error',
  error: '',
  path: 'None',
  pathDetail: '',
  signaling: 'self',
  signalingConnected: false,
  relay: 'self',
  relayConnected: false,
  role: 'guest',
  remotePeerId: '',
  rtt: 0,
  e2ee: false,
  direct: { state: 'off', lan: false, turn: false, detail: '' },
  hop: { local: 0, remote: 0 },
}

const SPEAKING_LEVEL = 12
/**
 * 发送通道里最多允许积压这么多字节的音频（约 1 秒的量）。超过就直接丢新帧：
 * 网络卡顿时宁可让对端短暂静音，也不能把几秒前的语音排进队列、越积越延迟。
 */
const AUDIO_BACKLOG_LIMIT = 8 * 1024
/** 自动重连的退避间隔（毫秒）：先快后慢，覆盖大约三分半钟的网络中断；用完还连不上就停下来，让用户手动重连。 */
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000, 30000, 30000]

export function mapRoom(meta: api.RoomMeta): Room {
  return {
    id: meta.id,
    code: meta.code,
    name: meta.name,
    game: (meta.game as Room['game']) ?? null,
    host: meta.host,
    hostId: meta.hostId,
    hostColor: meta.hostColor,
    hostAvatar: meta.hostAvatar ?? null,
    region: meta.region,
    ping: meta.ping,
    players: meta.players,
    max: meta.max,
    locked: meta.locked,
    mode: meta.mode,
    tags: meta.tags ?? [],
    note: meta.note,
    voice: meta.voice,
    createdAt: meta.createdAt,
  }
}

function message(error: unknown): string {
  if (error instanceof api.ApiError) return error.message
  return error instanceof Error ? error.message : String(error)
}

export class MeshSession {
  private readonly peerId = Math.random().toString(36).slice(2, 10)
  private peer: BrowserPeer | null = null
  private voice: BrowserVoiceSession | null = null
  private link: LinkState = { ...IDLE_LINK, phase: 'connecting' }
  private linkError = ''
  private disconnected = false
  private joining = true
  private peers: api.PeerInfo[] = []
  private hadPeer = false
  private remoteProfile: RemoteProfile | null = null
  private remoteMuted = false
  private chat: ChatMessage[] = []
  private engineTunnel: EngineTunnel = { supported: false, on: false, detail: '' }
  private voiceState: VoiceSnapshot['state'] = 'idle'
  private voiceError = ''
  private options: VoiceOptions
  private room: Room
  private readonly up: number[] = []
  private readonly down: number[] = []
  private upNow = 0
  private downNow = 0
  private lastBytes = { up: 0, down: 0, at: 0 }
  private portErrors: Record<string, string> = {}
  private monitoring = false
  /** 上一次链路就绪时的角色；重连时带给服务器，免得先到者被重新判成 guest。 */
  private roleHint: 'host' | 'guest' | null = null
  private readonly rttHistory: number[] = []
  private readonly startedAt = Date.now()
  private disposed = false
  /** 每次 connect() 加一：被顶替的那次连接结算时据此作废。 */
  private connectGeneration = 0
  private readonly timers: number[] = []
  /** 自动重连：计时器与已经试过的次数。 */
  private reconnectTimer: number | null = null
  private attempts = 0

  constructor(private readonly config: SessionConfig) {
    this.options = { ...config.voice }
    this.room = config.room
    // 桌面壳转发出来的隧道帧：密封后发给对端。
    desktop.onTunnelFrame = (frame) => {
      void this.peer?.sendFrame(FRAME_TUNNEL, packTunnel(frame.streamId, frame.op, frame.data))
    }
  }

  get code(): string {
    return this.config.code
  }

  /* ── 生命周期 ─────────────────────────────────────────────────────────── */

  async connect(auto = false): Promise<void> {
    this.disconnected = false
    // 用户主动发起的连接（进房、切换连接方式、手动重连）重新计数；自动重连接着上次的次数。
    if (!auto) {
      this.attempts = 0
      this.clearReconnect()
    }
    // 重连会重新申请麦克风：上一次链路留下的语音会话先收掉，否则两路采集会同时发。
    await this.stopVoice()
    this.joining = true
    this.linkError = ''
    this.link = { ...this.link, phase: 'connecting', error: '' }
    // 重连：上一次的端先收掉（它若还在等对端，这次调用会让它作废）。
    this.peer?.stop()
    this.emit()

    const peer = new BrowserPeer(
      this.config.code,
      this.peerId,
      {
        log: (level, text) => log(level, text),
        onPeers: (peers) => this.onPeers(peers),
        onFrame: (kind, body) => {
          if (kind === FRAME_AUDIO) this.voice?.receive(body)
          else if (kind === FRAME_TUNNEL) {
            const frame = unpackTunnel(body)
            if (frame) desktop.tunnelFrame(frame)
          }
        },
        onCtrl: (ctrl) => this.onCtrl(ctrl),
        onLink: (state) => {
          // 被顶替的旧端不再改状态，也不再触发重连。
          if (this.peer !== peer) return
          if (state.rtt > 0 && state.rtt !== this.link.rtt) {
            this.rttHistory.push(Math.round(state.rtt))
            if (this.rttHistory.length > 16) this.rttHistory.shift()
          }
          this.link = state
          // 链路就绪之后中继与直连都断了（网络变化、对端页面被冻结）：自动重连。
          if (state.phase === 'error' && state.error) this.scheduleReconnect()
          this.emit()
        },
        onTraffic: () => undefined,
      },
      this.config.relay,
      this.roleHint,
    )
    this.peer = peer
    const generation = ++this.connectGeneration

    // 心跳与吞吐采样从进房间就开始：一个人等对端时，房间也要留在注册表里。
    this.startTimers()
    void this.beat()

    try {
      await peer.start()
      if (generation !== this.connectGeneration) return
      this.joining = false
      this.attempts = 0
      this.roleHint = peer.role
      this.link = peer.linkState()
      peer.setProfile(this.localProfile())
      await this.startVoice()
      void this.syncPorts()
      this.emit()
    } catch (error) {
      // 这次连接已经作废（被重连顶替、用户手动断开或退了房）：不改状态，也不往上抛。
      if (generation !== this.connectGeneration || this.disposed || this.disconnected) return
      this.joining = false
      this.linkError = message(error)
      this.link = { ...peer.linkState(), phase: 'error', error: this.linkError }
      log('error', `链路失败：${this.linkError}`)
      // 失败了就按退避间隔再试：网络抖动、换网络、服务器重启都会走到这里。
      // 名册里有没有对端都可能是误判（信令也断着的时候名册是空的），所以不拿它当条件。
      this.scheduleReconnect()
      this.emit()
      throw error
    }
  }

  /** 换一种连接方式：信令与中继都按新的偏好重建，房间、聊天与设置不变。 */
  async switchRelay(preference: RelayPreference): Promise<void> {
    if (this.disposed) return
    this.config.relay = preference
    await this.connect()
  }

  /** 链路中断后的自动重连：按退避间隔试几次，连上即清零；用户手动断开或退房时不重连。 */
  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null || this.disconnected || this.disposed) return
    const delay = RECONNECT_DELAYS_MS[this.attempts]
    if (delay === undefined) {
      log('warn', `自动重连 ${this.attempts} 次仍失败：点「重新连接」再试`)
      return
    }
    this.attempts++
    log('info', `链路中断，${delay / 1000} 秒后自动重连（第 ${this.attempts} 次）`)
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null
      if (this.disconnected || this.disposed) return
      void this.connect(true).catch(() => undefined)
    }, delay)
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  /** 手动断开链路（隧道页的「滑动断开」）：语音与中继都停，房间本身保留。 */
  async disconnect(): Promise<void> {
    this.clearReconnect()
    await this.stopVoice()
    this.stopTimers()
    this.peer?.stop()
    this.peer = null
    this.disconnected = true
    this.link = { ...IDLE_LINK }
    await desktop.closePorts()
    log('info', '链路已手动断开')
    this.emit()
  }

  /** 离开房间：停掉一切并通知后端。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.clearReconnect()
    await this.stopVoice()
    this.stopTimers()
    this.peer?.stop()
    this.peer = null
    desktop.onTunnelFrame = () => {}
    await desktop.closePorts().catch(() => undefined)
    await api.leaveRoom(this.config.code, this.config.profile.id, this.peerId).catch(() => undefined)
  }

  /* ── 语音 ─────────────────────────────────────────────────────────────── */

  async startVoice(): Promise<void> {
    if (!this.room.voice) {
      this.voiceState = 'idle'
      return
    }
    if (!BrowserVoiceSession.supported()) {
      this.voiceState = 'failed'
      this.voiceError = '此浏览器不支持 WebCodecs Opus 编解码，语音不可用'
      log('warn', 'WebCodecs AudioEncoder 不可用')
      return
    }

    this.voiceState = 'starting'
    this.voiceError = ''
    this.emit()
    const peer = this.peer
    let sendChain: Promise<void> = Promise.resolve()
    this.voice = new BrowserVoiceSession(
      (packet) => {
        if (!peer || !peer.canSend || peer.bufferedAmount > AUDIO_BACKLOG_LIMIT) return
        // 逐帧串行发送：密封（WebCrypto）是异步的，并发调用不保证按顺序发出，而音频帧乱序会被
        // 对端当成丢包与抖动。队列里只留顺序，不积压（拥塞时上面的阈值直接丢新帧）。
        const frame = packet.slice()
        sendChain = sendChain
          .then(async () => {
            if (!peer.canSend || peer.bufferedAmount > AUDIO_BACKLOG_LIMIT) return
            await peer.sendFrame(FRAME_AUDIO, frame)
          })
          .catch(() => undefined)
      },
      (level, text) => log(level, text),
      this.options,
    )

    try {
      await this.voice.start()
      this.voiceState = 'on'
      this.voice.setMonitor(this.monitoring)
    } catch (error) {
      this.voiceState = 'failed'
      this.voiceError = `麦克风不可用：${message(error)}`
      log('warn', `语音启动失败：${message(error)}`)
      await this.voice.stop().catch(() => undefined)
      this.voice = null
    }
    this.emit()
  }

  async stopVoice(): Promise<void> {
    await this.voice?.stop().catch(() => undefined)
    this.voice = null
    this.voiceState = 'idle'
  }

  /** 本地试听麦克风（会重启语音后保持）。 */
  setMonitor(on: boolean): void {
    this.monitoring = on
    this.voice?.setMonitor(on)
  }

  isMonitoring(): boolean {
    return this.monitoring
  }

  async setVoiceOptions(patch: Partial<VoiceOptions>): Promise<void> {
    const restart = this.voice ? this.voice.update(patch) : false
    this.options = { ...this.options, ...patch }
    this.config.onVoiceOptions(this.options)
    if (this.voice && restart) {
      await this.stopVoice()
      await this.startVoice()
    }
    if ('muted' in patch) void this.peer?.sendCtrl({ t: 'voice', muted: this.options.muted })
    this.emit()
  }

  /* ── 聊天 / 隧道 / 房间 ───────────────────────────────────────────────── */

  async sendChat(text: string): Promise<boolean> {
    const trimmed = text.trim().slice(0, 2000)
    if (!trimmed) return false
    const profile = this.config.profile
    const id = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    const sent = await this.peer?.sendCtrl({ t: 'chat', id, text: trimmed, at: Date.now() })
    if (!sent) return false

    this.chat = [
      ...this.chat,
      {
        id,
        author: profile.name,
        initial: initialOf(profile.name),
        color: profile.color,
        avatar: profile.avatar,
        text: trimmed,
        time: clockTime(),
        self: true,
        pending: true,
      },
    ]
    this.emit()
    return true
  }

  clearChat(): void {
    this.chat = []
    this.emit()
  }

  /** 让对端的原生引擎启停它的本地转发（经加密控制帧，引擎实际执行后回状态）。 */
  async toggleEngineTunnel(): Promise<boolean> {
    if (!this.peer?.linkReady) return false
    const next = !this.engineTunnel.on
    const ok = await this.peer.sendCtrl({ t: 'ctrl', peer: this.peerId, tunnel: next })
    if (ok) log('info', `已请求对端${next ? '开启' : '关闭'}隧道转发`)
    return ok
  }

  /** 本机昵称 / 头像变更后，重新通告给对端并刷新房间心跳。 */
  async announceProfile(): Promise<void> {
    this.peer?.setProfile(this.localProfile())
    await this.beat()
    this.emit()
  }

  /** 动作层换了新的身份对象（昵称、头像或设备名变了）：会话里的引用跟着换，再通告给对端。 */
  async updateLocalProfile(profile: Profile): Promise<void> {
    this.config.profile = profile
    await this.announceProfile()
  }

  /** 播放测试音；语音会话没起来时抛错。 */
  async playTone(): Promise<void> {
    if (!this.voice) throw new Error('语音会话尚未启动')
    await this.voice.playTestTone()
  }

  async updateRoom(patch: { name?: string; game?: string | null; locked?: boolean; voice?: boolean; note?: string }): Promise<void> {
    const result = await api.patchRoom(this.config.code, this.config.profile.id, patch)
    this.room = mapRoom(result.room)
    this.emit()
  }

  async refreshRoom(): Promise<void> {
    const info = await api.getRoom(this.config.code, this.config.profile.id)
    if (info.room) {
      this.room = mapRoom(info.room)
      this.emit()
    }
  }

  /* ── 诊断 ─────────────────────────────────────────────────────────────── */

  async diagnose(): Promise<DiagStep[]> {
    const steps: DiagStep[] = []
    const push = (tone: DiagStep['tone'], text: string) => steps.push({ id: `d_${steps.length}_${Date.now()}`, time: clockSeconds(), text, tone })
    const peer = this.peer

    const started = performance.now()
    try {
      await api.getHealth()
      push('ok', `后端可达 · ${apiBase() || window.location.origin} · ${Math.round(performance.now() - started)} ms`)
    } catch {
      push('bad', `后端不可达 · ${apiBase() || window.location.origin}`)
    }

    if (this.disconnected) {
      push('warn', '链路已被手动断开，重新连接后再诊断')
      return steps
    }

    const kindLabel = { cf: 'Cloudflare', self: '自建', http: 'HTTP 轮询' } as const
    const relayLabel = { cf: 'Cloudflare', self: '自建' } as const
    const direct = this.link.direct
    push(this.link.signalingConnected ? 'ok' : 'bad', `信令通道 ${kindLabel[this.link.signaling]} · ${this.link.signalingConnected ? '正常' : '未连接'}`)
    push(
      this.link.relayConnected || direct.state === 'open' ? 'ok' : 'bad',
      `中继通道 ${relayLabel[this.link.relay]} · ${this.link.relayConnected ? '正常' : direct.state === 'open' ? '未连接（直连已接管）' : '未连接'}`,
    )
    if (direct.state === 'open') push('ok', direct.detail)
    else if (direct.state === 'connecting') push('warn', '局域网直连协商中')
    else if (direct.state === 'failed') push('warn', `直连不可用（${direct.detail}），流量走中继`)
    else push('warn', this.remoteProfile?.engine ? '对端是原生引擎：直连由它自己的 UDP 打洞负责' : '局域网直连尚未协商，链路就绪后自动发起')
    push(this.link.e2ee ? 'ok' : 'bad', this.link.e2ee ? '端到端加密已建立 · ECDH-P256 → HKDF-SHA256 → AES-256-GCM' : '端到端密钥尚未派生')

    const others = this.peers.filter((item) => item.peerId !== this.peerId)
    if (others.length === 0) push('warn', '房间里还没有对端')
    else push('ok', `对端在线 · ${this.remoteProfile?.name || others[0].peerId} · RTT ${Math.round(this.link.rtt)} ms`)

    const frames = peer?.frames ?? { sealed: 0, opened: 0, dropped: 0 }
    if (frames.dropped > 0) push('warn', `有 ${frames.dropped} 帧解不开（已发送 ${frames.sealed} / 已解密 ${frames.opened}）`)
    else push('ok', `链路帧正常 · 已发送 ${frames.sealed} / 已解密 ${frames.opened} / 解不开 0`)

    if (this.voiceState === 'on') {
      const stats = this.voice?.stats
      const total = (stats?.received ?? 0) + (stats?.lost ?? 0)
      const loss = total > 0 ? ((stats?.lost ?? 0) / total) * 100 : 0
      push('ok', `语音正常 · 已发 ${stats?.sent ?? 0} 帧 / 已收 ${stats?.received ?? 0} 帧 · 丢包 ${loss.toFixed(1)}% · 抖动 ${stats?.jitterMs ?? 0} ms`)
    } else if (this.voiceState === 'failed') {
      push('bad', this.voiceError || '语音不可用')
    } else if (!this.room.voice) {
      push('warn', '房主没有开启房间语音')
    } else {
      push('warn', '语音尚未启动')
    }

    const config = await api.getConfig().catch(() => null)
    if (config) {
      push('ok', `STUN ${config.stun.map((server) => server.urls).join('、')}`)
      push(config.turn.length > 0 ? 'ok' : 'warn', config.turn.length > 0 ? `TURN ${config.turn.length} 个已配置` : 'TURN 未配置：原生端打洞失败后直接落到 WebSocket 中继')
    }

    if (desktop.available) {
      const ports = this.config.ports()
      const failed = ports.filter((port) => this.portErrors[port.id])
      if (ports.length === 0) push('warn', '没有配置端口映射')
      else if (failed.length > 0) push('warn', `${failed.length} 条端口映射打开失败：${failed.map((port) => `${port.local}/${port.proto} ${this.portErrors[port.id]}`).join('；')}`)
      else push('ok', `${ports.length} 条端口映射正在监听`)
    }

    return steps
  }

  /* ── 内部 ─────────────────────────────────────────────────────────────── */

  snapshot(): SessionSnapshot {
    const peer = this.peer
    const profile = this.config.profile
    const speaking = this.voice?.speaking ?? false
    const options = this.options
    const remoteOnline = this.peers.some((item) => item.peerId !== this.peerId)

    const self: Member = {
      id: profile.id,
      peerId: this.peerId,
      name: profile.name,
      initial: initialOf(profile.name),
      color: profile.color,
      avatar: profile.avatar,
      role: peer?.role ?? 'guest',
      voice: options.muted ? 'muted' : speaking ? 'speaking' : 'on',
      ping: Math.round(this.link.rtt),
      device: profile.device,
      volume: 100,
      self: true,
      online: !this.disconnected,
      engine: false,
    }

    const members: Member[] = [self]
    const remoteId = peer?.remotePeerId || this.peers.find((item) => item.peerId !== this.peerId)?.peerId || ''
    if (remoteId) {
      const remote = this.remoteProfile
      const remoteName = remote?.name || `对端 ${remoteId.slice(0, 6)}`
      members.push({
        id: remote?.userId || `peer:${remoteId}`,
        peerId: remoteId,
        name: remoteName,
        initial: initialOf(remoteName),
        color: remote?.color ?? '#8b7bff',
        avatar: remote?.avatar ?? null,
        role: this.link.role === 'host' ? 'guest' : 'host',
        voice: this.remoteMuted ? 'muted' : this.voiceState === 'on' && this.remoteLevelNow() > SPEAKING_LEVEL ? 'speaking' : 'on',
        ping: Math.round(this.link.rtt),
        device: remote?.device || '未知设备',
        volume: options.outputVolume,
        self: false,
        online: remoteOnline && !this.disconnected,
        engine: remote?.engine ?? true,
      })
    }

    return {
      code: this.config.code,
      publicRoomId: api.publicRoomId(this.config.code),
      peerId: this.peerId,
      room: this.room,
      isHost: this.room.hostId === profile.id,
      link: this.link,
      linkError: this.linkError,
      disconnected: this.disconnected,
      joining: this.joining,
      rtt: Math.round(this.link.rtt),
      members,
      peers: this.peers,
      chat: this.chat,
      remoteProfile: this.remoteProfile,
      remoteMuted: this.remoteMuted,
      engineTunnel: this.engineTunnel,
      voice: {
        state: this.voiceState,
        error: this.voiceError,
        options,
        stats: this.voice
          ? { ...this.voice.stats }
          : { sent: 0, received: 0, decoded: 0, played: 0, lost: 0, jitterMs: 0, underruns: 0, bufferMs: 0 },
        supported: BrowserVoiceSession.supported(),
      },
      throughput: { up: this.up.slice(), down: this.down.slice() },
      rttHistory: this.rttHistory.slice(),
      monitoring: this.monitoring,
      frames: peer ? { ...peer.frames } : { sealed: 0, opened: 0, dropped: 0 },
      startedAt: this.startedAt,
      diagRunning: false,
    }
  }

  private remoteLevelNow(): number {
    return this.voice?.remoteLevel ?? 0
  }

  private localProfile(): LocalProfile {
    const profile = this.config.profile
    return { userId: profile.id, name: profile.name, color: profile.color, device: profile.device, avatar: profile.avatar }
  }

  private userCard(): api.UserCard {
    const profile = this.config.profile
    return { id: profile.id, name: profile.name, color: profile.color, device: profile.device }
  }

  private emit(): void {
    if (!this.disposed) this.config.onChange(this.snapshot())
  }

  private onPeers(peers: api.PeerInfo[]): void {
    this.peers = peers
    const hasPeer = peers.some((item) => item.peerId !== this.peerId)
    if (hasPeer && !this.hadPeer) this.config.onNotice({ title: '对端已加入房间', detail: this.room.name, tone: 'good' })
    if (!hasPeer && this.hadPeer) this.config.onNotice({ title: '对端已离开房间', detail: this.room.name, tone: 'warn' })
    this.hadPeer = hasPeer
    this.emit()
  }

  private onCtrl(ctrl: Record<string, unknown>): void {
    const type = String(ctrl.t ?? '')

    if (type === 'chat') {
      const text = String(ctrl.text ?? '').slice(0, 2000)
      if (!text) return
      const remote = this.remoteProfile
      const author = remote?.name || '对端'
      this.chat = [
        ...this.chat,
        {
          id: String(ctrl.id ?? `r_${Date.now()}`),
          author,
          initial: initialOf(author),
          color: remote?.color ?? '#8b7bff',
          avatar: remote?.avatar ?? null,
          text,
          time: clockTime(new Date(Number(ctrl.at) || Date.now())),
        },
      ]
      this.emit()
      return
    }

    if (type === 'chat-ack') {
      const id = String(ctrl.id ?? '')
      this.chat = this.chat.map((item) => (item.id === id ? { ...item, pending: false } : item))
      this.emit()
      return
    }

    if (type === 'profile') {
      this.remoteProfile = ctrl.profile as RemoteProfile
      this.engineTunnel = { ...this.engineTunnel, supported: this.remoteProfile.engine }
      this.emit()
      return
    }

    if (type === 'voice') {
      this.remoteMuted = ctrl.muted === true
      this.emit()
      return
    }

    if (typeof ctrl.tunnel === 'boolean') {
      const listen = ctrl.listen ? `对端监听 ${String(ctrl.listen)}` : ''
      const target = ctrl.target ? `对端目标 ${String(ctrl.target)}` : ''
      this.engineTunnel = { supported: true, on: ctrl.tunnel, detail: [listen, target].filter(Boolean).join(' → ') }
      this.emit()
      return
    }

    if (typeof ctrl.path === 'string') {
      this.link = { ...this.link, path: ctrl.path as LinkState['path'], pathDetail: String(ctrl.detail ?? '') }
      this.emit()
    }
  }

  private startTimers(): void {
    this.stopTimers()
    this.lastBytes = { up: this.peer?.bytesUp ?? 0, down: this.peer?.bytesDown ?? 0, at: performance.now() }

    this.timers.push(
      window.setInterval(() => {
        this.config.onMeters({
          local: this.voice?.localLevel ?? 0,
          remote: this.voice?.remoteLevel ?? 0,
          up: this.upNow,
          down: this.downNow,
          speaking: this.voice?.speaking ?? false,
        })
      }, 100),
    )

    this.timers.push(
      window.setInterval(() => {
        const peer = this.peer
        const now = performance.now()
        if (peer && this.link.phase === 'ready') {
          const seconds = Math.max(0.2, (now - this.lastBytes.at) / 1000)
          this.upNow = Math.round(((peer.bytesUp - this.lastBytes.up) * 8) / 1000 / seconds)
          this.downNow = Math.round(((peer.bytesDown - this.lastBytes.down) * 8) / 1000 / seconds)
          this.lastBytes = { up: peer.bytesUp, down: peer.bytesDown, at: now }
        } else {
          this.upNow = 0
          this.downNow = 0
        }
        this.up.push(this.upNow)
        this.down.push(this.downNow)
        if (this.up.length > 60) this.up.shift()
        if (this.down.length > 60) this.down.shift()
        this.emit()
      }, 1000),
    )

    this.timers.push(window.setInterval(() => void this.beat(), 15000))
  }

  private stopTimers(): void {
    for (const timer of this.timers) window.clearInterval(timer)
    this.timers.length = 0
    this.upNow = 0
    this.downNow = 0
  }

  private async beat(): Promise<void> {
    const peer = this.peer
    if (!peer || this.disposed || this.disconnected) return
    const remoteId = peer.remotePeerId
    // 只报当前还在名册里的对端：已经离开的对端不能再当占位成员报上去，否则房间会一直显示满员。
    const present = remoteId.length > 0 && this.peers.some((item) => item.peerId === remoteId)
    const seen = present
      ? [
          {
            peerId: remoteId,
            name: this.remoteProfile?.name ?? '',
            device: this.remoteProfile?.device ?? '',
            role: this.link.role === 'host' ? 'guest' : 'host',
            path: 'relay',
          },
        ]
      : []
    try {
      const result = await api.heartbeat(this.config.code, {
        user: this.userCard(),
        peerId: this.peerId,
        role: peer.role,
        rtt: Math.round(peer.rtt),
        path: this.link.path,
        muted: this.options.muted,
        speaking: this.voice?.speaking ?? false,
        seen,
      })
      this.room = mapRoom(result.room)
      this.emit()
    } catch (error) {
      // 旧版后端没有心跳端点：不算错误，只是房间列表里看不到自己。
      if (!(error instanceof api.ApiError && (error.status === 404 || error.status === 405))) {
        log('warn', `房间心跳失败：${message(error)}`)
      }
    }
  }

  private async syncPorts(): Promise<void> {
    if (!desktop.available || this.disposed) return
    const ports = this.config.ports()
    if (ports.length === 0) return
    try {
      const statuses = await desktop.openPorts(ports, this.link.role)
      this.portErrors = Object.fromEntries(statuses.filter((status) => !status.ok).map((status) => [status.id, status.error]))
      this.emit()
    } catch (error) {
      log('warn', `端口映射打开失败：${message(error)}`)
    }
  }

  /** 端口映射变更后由动作层调用，重新下发。 */
  async resyncPorts(): Promise<void> {
    if (!desktop.available || this.disposed || this.disconnected || !this.peer?.linkReady) return
    await desktop.closePorts().catch(() => undefined)
    await this.syncPorts()
  }
}
