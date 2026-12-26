/**
 * 后端（mesh-signal）HTTP 客户端。
 *
 * 现有端点（/v1/rooms、/v1/rooms/{code}、/v1/config、HTTP 信令信箱）保持原样；
 * 房间注册表、心跳、好友、在线与邀请是这一轮补上的端点，错误体统一为 { error: { code, message } }。
 */
import { ALPHABET, apiBase, MAX_PEERS } from './config'

export interface StunServer {
  urls: string
}

export interface TurnServer {
  urls: string | string[]
  username?: string
  credential?: string
}

export interface PeerInfo {
  peerId: string
  role: string
  joinedAt?: string
  lastSeen?: string
}

export type PathKind = 'None' | 'P2P' | 'Relay(CF)' | 'Relay(Self)' | 'Relay(TURN)'

/** 房间注册表里的一条记录（大厅列表与房间页共用）。 */
export interface RoomMeta {
  id: string
  code: string
  name: string
  game: string | null
  host: string
  hostId: string
  hostColor: string
  hostAvatar?: string | null
  region: string
  ping: number
  players: number
  max: number
  locked: boolean
  mode: 'p2p' | 'relay'
  tags: string[]
  note?: string
  voice: boolean
  createdAt: number
}

export interface MemberInfo {
  id: string
  peerId: string
  name: string
  initial: string
  color: string
  /** 自定义头像（data URL）；为空时用首字加颜色。 */
  avatar?: string | null
  device: string
  role: 'host' | 'guest'
  muted: boolean
  speaking: boolean
  rtt: number
  path: string
  lastSeen: number
}

export interface RoomInfo {
  code: string
  publicRoomId: string
  exists: boolean
  peers: PeerInfo[]
  stun: StunServer[]
  turn: TurnServer[]
  createdAt?: string
  room?: RoomMeta | null
  members?: MemberInfo[]
  canJoin?: boolean
  reason?: string
}

export interface MeshConfig {
  stun: StunServer[]
  turn: TurnServer[]
  codec: { name: string; sampleRate: number; channels: number; frameMs: number; bitrate: number }
  crypto: { kex: string; kdf: string; aead: string }
  /** 两个中继端点；后端没配置的那个不会出现。自建为空时表示同源。 */
  relay: { cf?: string; self?: string }
}

export interface UserCard {
  id: string
  name: string
  color: string
  device: string
  /** 自定义头像（data URL）；随心跳登记到注册表，大厅与好友列表里的人都能看到。 */
  avatar?: string | null
}

export interface FriendInfo {
  id: string
  name: string
  initial: string
  color: string
  avatar?: string | null
  online: boolean
  status: 'online' | 'in-room' | 'offline'
  detail: string
  room: string | null
  roomName: string | null
  game: string | null
  lastSeen: number
}

export interface InviteInfo {
  id: string
  from: string
  fromName: string
  fromColor: string
  fromAvatar?: string | null
  room: string
  roomName: string
  game: string | null
  at: number
}

export interface JoinRequestInfo {
  id: string
  from: string
  fromName: string
  fromColor: string
  fromAvatar?: string | null
  room: string
  roomName: string
  at: number
}

export interface PresenceResult {
  friends: FriendInfo[]
  invites: InviteInfo[]
  requests: JoinRequestInfo[]
  online: number
  rooms: number
}

export interface HeartbeatInput {
  user: UserCard
  peerId: string
  role: 'host' | 'guest'
  rtt: number
  path: PathKind
  muted: boolean
  speaking: boolean
  seen: { peerId: string; name: string; device: string; role: string; path: string }[]
}

export interface HeartbeatResult {
  room: RoomMeta
  members: MemberInfo[]
}

export interface RoomListResult {
  rooms: RoomMeta[]
  total: number
  online: number
}

export interface VersionInfo {
  version: string
  protocol: string
  maxPeers: number
  builtAt: string
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase()}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  const text = await response.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }

  if (!response.ok) {
    const error = (body as { error?: unknown } | null)?.error
    if (error && typeof error === 'object') {
      const structured = error as { code?: string; message?: string }
      throw new ApiError(response.status, structured.code ?? `HTTP_${response.status}`, structured.message ?? `HTTP ${response.status}`)
    }
    throw new ApiError(response.status, typeof error === 'string' ? error : `HTTP_${response.status}`, `HTTP ${response.status}`)
  }
  return body as T
}

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) })

/* ── 房间码 ─────────────────────────────────────────────────────────────── */

/** 规范成 XXXX-XXXX-XXXX-XXXX；不是 16 位合法字符时返回 null。 */
export function normalizeRoom(raw: string): string | null {
  const chars = raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (chars.length !== 16) return null
  for (const c of chars) if (!ALPHABET.includes(c)) return null
  return [0, 1, 2, 3].map((i) => chars.slice(i * 4, i * 4 + 4)).join('-')
}

/** 输入框里随打字补分隔符。 */
export function formatRoomInput(raw: string): string {
  const chars = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
  return chars.replace(/(.{4})(?=.)/g, '$1-')
}

/** 房间码的公开半段（只有它会发给中继/Worker）。 */
export function publicRoomId(code: string): string {
  const parts = code.split('-')
  return `${parts[0]}-${parts[1]}`
}

/* ── 端点 ───────────────────────────────────────────────────────────────── */

export const getHealth = () => request<{ status: string; service: string }>('/healthz')
export const getConfig = () => request<MeshConfig>('/v1/config')
export const getVersion = () => request<VersionInfo>('/v1/version')

export const createRoom = (user: UserCard, options: { name?: string; game?: string | null; locked?: boolean; voice?: boolean; note?: string } = {}) =>
  request<RoomInfo>('/v1/rooms', json({ user, ...options }))

export const getRoom = (code: string, userId?: string) =>
  request<RoomInfo>(`/v1/rooms/${encodeURIComponent(code)}${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`)

export const joinRoom = (code: string, user: UserCard) =>
  request<{ room: RoomMeta; members: MemberInfo[] }>(`/v1/rooms/${encodeURIComponent(code)}/join`, json({ user }))

export const heartbeat = (code: string, input: HeartbeatInput) =>
  request<HeartbeatResult>(`/v1/rooms/${encodeURIComponent(code)}/heartbeat`, json(input))

export const leaveRoom = (code: string, userId: string, peerId: string) =>
  request<{ ok: boolean }>(`/v1/rooms/${encodeURIComponent(code)}/leave`, json({ userId, peerId }))

export const patchRoom = (
  code: string,
  userId: string,
  patch: { name?: string; game?: string | null; locked?: boolean; voice?: boolean; note?: string },
) => request<{ room: RoomMeta }>(`/v1/rooms/${encodeURIComponent(code)}`, { method: 'PATCH', body: JSON.stringify({ userId, ...patch }) })

export const requestJoin = (code: string, user: UserCard) =>
  request<{ ok: boolean }>(`/v1/rooms/${encodeURIComponent(code)}/request`, json({ user }))

export const listRooms = (params: { game?: string; voice?: boolean; sort?: 'ping' | 'players' | 'new'; userId?: string } = {}) => {
  const query = new URLSearchParams()
  if (params.game) query.set('game', params.game)
  if (params.voice) query.set('voice', 'true')
  if (params.sort) query.set('sort', params.sort)
  if (params.userId) query.set('userId', params.userId)
  const suffix = query.toString()
  return request<RoomListResult>(`/v1/rooms${suffix ? `?${suffix}` : ''}`)
}

export const presence = (user: UserCard, room: string | null) => request<PresenceResult>('/v1/presence', json({ user, room }))

export const addFriend = (userId: string, friendId: string) => request<{ friend: FriendInfo }>('/v1/friends', json({ userId, friendId }))

export const removeFriend = (userId: string, friendId: string) =>
  request<{ ok: boolean }>(`/v1/friends/${encodeURIComponent(userId)}/${encodeURIComponent(friendId)}`, { method: 'DELETE' })

export const sendInvite = (from: UserCard, to: string, room: string) => request<{ ok: boolean }>('/v1/invites', json({ from, to, room }))

export { MAX_PEERS }
