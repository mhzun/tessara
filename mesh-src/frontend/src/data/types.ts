/** 界面与核心层共用的数据模型。字段名尽量与后端注册表返回的 JSON 对齐。 */

export type GameId =
  | 'eldenring'
  | 'ittakestwo'
  | 'stardew'
  | 'terraria'
  | 'minecraft'
  | 'l4d2'
  | 'dontstarve'
  | 'palworld'
  | 'deeprock'
  | 'sonsforest'

export type Game = {
  id: GameId
  name: string
  short: string
  /** 图标底色（两个色，渐变）。 */
  from: string
  to: string
  /** 联机方式。 */
  transport: 'lan' | 'p2p' | 'dedicated'
  exe?: string
  defaultPort?: number
}

export type Room = {
  id: string
  code: string
  name: string
  game: GameId | null
  host: string
  hostId: string
  hostColor: string
  /** 房主的自定义头像（data URL）；为空时用首字加颜色。 */
  hostAvatar?: string | null
  /** 房主所在的链路（CF 中继 / 自建中继 / P2P）。 */
  region: string
  /** 房主上报的链路延迟（毫秒），0 表示未知。 */
  ping: number
  players: number
  max: number
  /** 仅好友可加入。 */
  locked: boolean
  mode: 'p2p' | 'relay'
  tags: string[]
  note?: string
  voice: boolean
  createdAt: number
}

export type Member = {
  id: string
  peerId: string
  name: string
  initial: string
  color: string
  avatar?: string | null
  role: 'host' | 'guest'
  voice: 'speaking' | 'on' | 'muted'
  ping: number
  device: string
  /** 本机给该成员设的音量（0–200）。 */
  volume: number
  self: boolean
  online: boolean
  /** 对端是原生引擎（mesh-peer）而不是浏览器。 */
  engine: boolean
}

export type ChatMessage = {
  id: string
  author: string
  initial: string
  color: string
  avatar?: string | null
  text: string
  time: string
  self?: boolean
  /** 已发出、还没收到对端回执。 */
  pending?: boolean
}

export type Port = {
  id: string
  local: number
  proto: 'TCP' | 'UDP'
  /** 对端地址，形如 127.0.0.1:7777。 */
  target: string
  note: string
  /** 桌面端最近一次打开时的错误（浏览器端不发端口）。 */
  error?: string
}

export type Friend = {
  id: string
  name: string
  initial: string
  color: string
  /** 好友的自定义头像（data URL）；为空时用首字加颜色。 */
  avatar?: string | null
  status: 'online' | 'in-room' | 'offline'
  detail: string
  room: string | null
}

export type NoticeAction =
  | { kind: 'join'; code: string }
  | { kind: 'accept'; userId: string; name: string }
  | { kind: 'route'; route: 'lobby' | 'room' | 'tunnel' | 'voice' | 'settings' }

export type Notice = {
  id: string
  title: string
  detail: string
  time: string
  tone: 'good' | 'warn' | 'bad' | 'idle'
  read: boolean
  action?: NoticeAction
}

export type DiagStep = {
  id: string
  time: string
  text: string
  tone: 'ok' | 'warn' | 'bad'
}
