/**
 * 信令：自建后端的 WebSocket 优先，Cloudflare Worker 兜底，全都不通时退到 HTTP 轮询信箱
 * （POST join/send/leave，GET 取走信箱）。页面从不接触云厂商的 API，也不持有令牌。
 *
 * 「自动」的顺序是固定的（自建 → Cloudflare），不按各自测到的延迟排：两台设备必须落在同一个
 * 服务器上才能互相看到，顺序固定就不会出现一台在自建、一台在 Cloudflare 的错配。
 */
import { publicRoomId } from './api'
import { endpoints, endpointOrder, httpBase, wsBase, type EndpointId } from './endpoints'

export type SignalingKind = 'cf' | 'self' | 'http'
/** 中继/信令偏好：自动（自建→CF→HTTP 轮询），或只用其中某一个。 */
export type RelayPreference = 'auto' | 'cf' | 'self'

/** WebSocket 握手超过这么久既不成功也不报错（边缘节点收了连接却不回 101）就按失败处理，落到下一级。 */
const HANDSHAKE_TIMEOUT_MS = 8000

export class SignalingClient {
  private socket: WebSocket | null = null
  private pingTimer: number | null = null
  private pollTimer: number | null = null
  /** 调用方已经主动关闭：之后不能再触发「落到下一级」。 */
  private closed = false

  public kind: SignalingKind = 'self'
  public url = ''
  public connected = false
  public onMessage: (message: Record<string, unknown>) => void = () => {}
  public onOpen: () => void = () => {}
  public onClose: (reason: string) => void = () => {}

  constructor(
    private readonly roomCode: string,
    private readonly peerId: string,
    private readonly preference: RelayPreference = 'auto',
    /** 重连时带上上次的角色：否则服务器会按「房间里已有人」把先到者重新判成 guest，两端方向密钥就对不上了。 */
    private readonly role: 'host' | 'guest' | null = null,
  ) {}

  connect(): void {
    this.closed = false
    // 重连：上一条通道留下的心跳与轮询先停掉，免得两套同时跑。
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer)
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer)
    this.pingTimer = null
    this.pollTimer = null
    this.connected = false
    const publicId = publicRoomId(this.roomCode)
    const query = `peer=${encodeURIComponent(this.peerId)}${this.role ? `&role=${this.role}` : ''}`
    const levels: Record<EndpointId, { ws: string; http: string }> = {
      self: {
        ws: `${wsBase(endpoints.self)}/ws/room/${this.roomCode}?${query}`,
        http: `${endpoints.self}/v1/rooms/${encodeURIComponent(this.roomCode)}/signal`,
      },
      cf: { ws: `${wsBase(endpoints.cf)}/signal/${publicId}?${query}`, http: `${httpBase(endpoints.cf)}/signal/${publicId}` },
    }
    const order = endpointOrder(this.preference)
    const unreachable = () => this.onClose('signaling unreachable')
    if (order.length === 0) {
      unreachable()
      return
    }

    // 每一级失败都落到下一级：按顺序试 WebSocket，全断了再按同样的顺序退到 HTTP 轮询，最后判定不可达。
    const pollAt = (index: number): void => {
      if (index >= order.length) {
        unreachable()
        return
      }
      this.startPolling(levels[order[index]].http, () => pollAt(index + 1))
    }
    const openAt = (index: number): void => {
      if (index >= order.length) {
        pollAt(0)
        return
      }
      const id = order[index]
      this.open(levels[id].ws, id, () => openAt(index + 1))
    }
    openAt(0)
  }

  private open(url: string, kind: SignalingKind, onFail: () => void): void {
    let settled = false
    const socket = new WebSocket(url)
    this.socket = socket
    this.url = url
    this.kind = kind

    const fail = () => {
      if (settled || this.closed) return
      settled = true
      window.clearTimeout(timer)
      onFail()
    }
    const timer = window.setTimeout(() => {
      if (settled) return
      socket.close()
      fail()
    }, HANDSHAKE_TIMEOUT_MS)

    socket.onopen = () => {
      settled = true
      window.clearTimeout(timer)
      this.connected = true
      this.onOpen()
      this.pingTimer = window.setInterval(() => this.send({ t: 'ping' }), 15000)
    }
    socket.onerror = () => fail()
    socket.onclose = () => {
      if (!settled) {
        fail()
        return
      }
      this.connected = false
      if (!this.closed) this.onClose('closed')
    }
    socket.onmessage = (event) => {
      this.deliver(String(event.data))
    }
  }

  private deliver(raw: string): void {
    try {
      this.onMessage(JSON.parse(raw) as Record<string, unknown>)
    } catch {
      // 忽略坏帧
    }
  }

  // ── HTTP 轮询（WebSocket 被挡时）─────────────────────────────────────────
  private startPolling(url: string, onFail: () => void): void {
    this.kind = 'http'
    this.url = url
    this.post({ t: 'join', peerId: this.peerId })
      .then((body) => {
        if (this.closed) return
        this.connected = true
        this.onOpen()
        this.onMessage({ t: 'joined', ...body })
        // 轮询只在加入成功之后才开始，免得往一个不可达的地址发消息。
        this.pollTimer = window.setInterval(() => void this.poll(), 2500)
      })
      .catch(() => {
        if (!this.closed) onFail()
      })
  }

  private async post(body: unknown): Promise<Record<string, unknown>> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return (await response.json()) as Record<string, unknown>
  }

  private async poll(): Promise<void> {
    try {
      const response = await fetch(`${this.url}?peer=${encodeURIComponent(this.peerId)}`)
      if (!response.ok || this.closed) return
      const body = (await response.json()) as Record<string, unknown>
      for (const message of (body.messages as Record<string, unknown>[] | undefined) ?? []) this.onMessage(message)
      this.onMessage({ t: 'roster', peers: body.peers })
    } catch {
      // 下一次轮询重试
    }
  }

  send(message: unknown): void {
    if (this.closed) return
    if (this.kind === 'http') {
      void this.post({ t: 'send', peerId: this.peerId, payload: message }).catch(() => undefined)
      return
    }
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message))
    }
  }

  close(): void {
    this.closed = true
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.kind === 'http') {
      void this.post({ t: 'leave', peerId: this.peerId }).catch(() => undefined)
      this.connected = false
      return
    }
    this.socket?.close()
    this.socket = null
    this.connected = false
  }
}
