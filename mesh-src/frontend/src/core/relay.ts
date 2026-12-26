/**
 * 房间的 WebSocket 中继：自建后端优先，Cloudflare Worker 兜底
 * （与信令同一个顺序，两端才会落在同一个服务器）。
 * 浏览器无法做 UDP 打洞，所以页面上的媒体路径只有这一条。
 */
import { publicRoomId } from './api'
import { endpoints, endpointOrder, wsBase, type EndpointId } from './endpoints'
import type { RelayPreference } from './signaling'

export type RelayKind = 'cf' | 'self'

/** WebSocket 握手超过这么久既不成功也不报错（边缘节点收了连接却不回 101）就按失败处理，落到下一级。 */
const HANDSHAKE_TIMEOUT_MS = 8000

export class RelayClient {
  public kind: RelayKind = 'self'
  public url = ''
  public connected = false
  public peerPresent = false

  public onBinary: (data: Uint8Array) => void = () => {}
  public onText: (message: Record<string, unknown>) => void = () => {}
  public onOpen: () => void = () => {}
  public onClose: (reason: string) => void = () => {}

  private socket: WebSocket | null = null
  /** 调用方已经主动关闭：之后不能再触发「落到下一级」。 */
  private closed = false

  constructor(
    private readonly roomCode: string,
    private readonly peerId: string,
    private readonly preference: RelayPreference = 'auto',
    private readonly role: 'host' | 'guest' | null = null,
  ) {}

  get bufferedAmount(): number {
    return this.socket?.bufferedAmount ?? 0
  }

  connect(): void {
    this.closed = false
    const query = `peer=${encodeURIComponent(this.peerId)}${this.role ? `&role=${this.role}` : ''}`
    const publicId = publicRoomId(this.roomCode)
    const urls: Record<EndpointId, string> = {
      self: `${wsBase(endpoints.self)}/ws/relay/${this.roomCode}?${query}`,
      cf: `${wsBase(endpoints.cf)}/relay/${publicId}?${query}`,
    }

    const unreachable = () => this.onClose('relay unreachable')
    const order = endpointOrder(this.preference)
    if (order.length === 0) {
      unreachable()
      return
    }
    const openAt = (index: number): void => {
      if (index >= order.length) {
        unreachable()
        return
      }
      const id = order[index]
      this.open(urls[id], id, () => openAt(index + 1))
    }
    openAt(0)
  }

  private open(url: string, kind: RelayKind, onFail: () => void): void {
    let settled = false
    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    this.url = url
    this.kind = kind

    const fail = (): void => {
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
    }
    socket.onerror = () => fail()
    socket.onclose = () => {
      if (!settled) {
        fail()
        return
      }
      this.connected = false
      this.peerPresent = false
      if (!this.closed) this.onClose('closed')
    }
    socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.onBinary(new Uint8Array(event.data))
        return
      }

      // 中继用文本帧通告 joined / peer-joined / peer-left。
      try {
        const message = JSON.parse(String(event.data)) as Record<string, unknown>
        const type = String(message.t ?? '')
        const peers = (message.peers as unknown[] | undefined) ?? []
        if (type === 'joined') this.peerPresent = peers.length >= 2
        else if (type === 'peer-joined') this.peerPresent = true
        else if (type === 'peer-left') this.peerPresent = false
        this.onText(message)
      } catch {
        // 忽略坏帧
      }
    }
  }

  send(frame: Uint8Array): void {
    if (this.closed) return
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(frame)
    }
  }

  close(): void {
    this.closed = true
    this.socket?.close()
    this.socket = null
    this.connected = false
    this.peerPresent = false
  }
}
