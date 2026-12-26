/**
 * Tessara 的演示数据。
 *
 * 这里的所有内容都是前端 mock：真实实现时替换为 `src/data/api.ts` 里的接口
 * （见项目根目录 API.md）。字段名刻意与接口契约保持一致，方便直接对接。
 */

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
  /** 卡片图标底色（两个色，渐变）。 */
  from: string
  to: string
  /** 联机方式：是否需要虚拟局域网。 */
  transport: 'lan' | 'p2p' | 'dedicated'
  exe?: string
  defaultPort?: number
}

export const GAMES: Game[] = [
  { id: 'eldenring', name: '艾尔登法环', short: 'ER', from: '#c9a227', to: '#6b4f12', transport: 'p2p', exe: 'eldenring.exe', defaultPort: 27015 },
  { id: 'ittakestwo', name: '双人成行', short: 'IT2', from: '#7c5cff', to: '#3b2a8c', transport: 'p2p', exe: 'ItTakesTwo.exe' },
  { id: 'stardew', name: '星露谷物语', short: 'SDV', from: '#7bc96f', to: '#2f6b3a', transport: 'lan', exe: 'Stardew Valley.exe', defaultPort: 24642 },
  { id: 'terraria', name: '泰拉瑞亚', short: 'TR', from: '#4cc9f0', to: '#1d5f7a', transport: 'lan', exe: 'Terraria.exe', defaultPort: 7777 },
  { id: 'minecraft', name: '我的世界', short: 'MC', from: '#79c47a', to: '#3a6b32', transport: 'lan', exe: 'javaw.exe', defaultPort: 25565 },
  { id: 'l4d2', name: '求生之路 2', short: 'L4D2', from: '#d9534f', to: '#6b1f1d', transport: 'lan', exe: 'left4dead2.exe', defaultPort: 27015 },
  { id: 'dontstarve', name: '饥荒：联机版', short: 'DST', from: '#b08968', to: '#4a3324', transport: 'lan', exe: 'dontstarve_steam.exe', defaultPort: 10999 },
  { id: 'palworld', name: '幻兽帕鲁', short: 'PW', from: '#5ec8d8', to: '#1f5a66', transport: 'dedicated', exe: 'Palworld-Win64-Shipping.exe', defaultPort: 8211 },
  { id: 'deeprock', name: '深岩银河', short: 'DRG', from: '#e0a33e', to: '#5e3c10', transport: 'p2p', exe: 'FSD-Win64-Shipping.exe' },
  { id: 'sonsforest', name: '森林之子', short: 'SOTF', from: '#8aa17b', to: '#33402c', transport: 'p2p', exe: 'SonsOfTheForest.exe' },
]

export const gameById = (id: GameId): Game => GAMES.find((g) => g.id === id) ?? GAMES[0]

export type Region = { id: string; label: string; country: string; ping: number }
export const REGIONS: Region[] = [
  { id: 'sha', label: '上海', country: 'CN', ping: 12 },
  { id: 'bjs', label: '北京', country: 'CN', ping: 24 },
  { id: 'can', label: '广州', country: 'CN', ping: 31 },
  { id: 'ctu', label: '成都', country: 'CN', ping: 38 },
  { id: 'hkg', label: '香港', country: 'HK', ping: 46 },
  { id: 'tyo', label: '东京', country: 'JP', ping: 62 },
  { id: 'sgp', label: '新加坡', country: 'SG', ping: 78 },
  { id: 'lax', label: '洛杉矶', country: 'US', ping: 152 },
  { id: 'fra', label: '法兰克福', country: 'DE', ping: 188 },
]

export type Member = {
  id: string
  name: string
  /** 头像上的字。 */
  initial: string
  color: string
  role: 'host' | 'guest'
  voice: 'speaking' | 'on' | 'muted'
  ping: number
  device: string
  /** 该成员的本地音量（0–200）。 */
  volume: number
}

export type RoomMode = 'p2p' | 'relay'

export type Room = {
  id: string
  code: string
  name: string
  game: GameId
  host: string
  hostColor: string
  region: string
  ping: number
  players: number
  max: number
  locked: boolean
  mode: RoomMode
  tags: string[]
  note?: string
  /** 房主是否已开启语音。 */
  voice: boolean
}

export const ROOMS: Room[] = [
  {
    id: 'r1',
    code: 'AQ7-3M2',
    name: '幽影树之夜 · 二周目',
    game: 'eldenring',
    host: '白露',
    hostColor: '#8b7bff',
    region: '上海',
    ping: 12,
    players: 3,
    max: 8,
    locked: true,
    mode: 'p2p',
    tags: ['无 mod', '语音'],
    note: '打到女武神，缺一个坦',
    voice: true,
  },
  {
    id: 'r2',
    code: 'K2D-9FX',
    name: '双人成行 全成就',
    game: 'ittakestwo',
    host: 'Mochi',
    hostColor: '#f472b6',
    region: '广州',
    ping: 28,
    players: 1,
    max: 2,
    locked: false,
    mode: 'p2p',
    tags: ['新手友好'],
    note: '缺一个人，随时开',
    voice: true,
  },
  {
    id: 'r3',
    code: 'T8H-4LR',
    name: '星露谷 · 第三年春天',
    game: 'stardew',
    host: '老陈',
    hostColor: '#34d399',
    region: '成都',
    ping: 36,
    players: 4,
    max: 8,
    locked: false,
    mode: 'relay',
    tags: ['长期档', '语音', '轻 mod'],
    voice: true,
  },
  {
    id: 'r4',
    code: 'W3N-7QA',
    name: '泰拉瑞亚 灾厄开荒',
    game: 'terraria',
    host: 'Nyx',
    hostColor: '#22d3ee',
    region: '北京',
    ping: 22,
    players: 5,
    max: 8,
    locked: false,
    mode: 'relay',
    tags: ['灾厄 mod', '白天场'],
    voice: false,
  },
  {
    id: 'r5',
    code: 'M6P-1ZK',
    name: 'MC 生电服 · 周末开放',
    game: 'minecraft',
    host: '红石搬运工',
    hostColor: '#fbbf24',
    region: '香港',
    ping: 48,
    players: 7,
    max: 12,
    locked: false,
    mode: 'relay',
    tags: ['1.21.4', '原版', '语音'],
    voice: true,
  },
  {
    id: 'r6',
    code: 'B4S-8VT',
    name: '求生之路 写专 8 人',
    game: 'l4d2',
    host: 'DoctorK',
    hostColor: '#ef4444',
    region: '上海',
    ping: 15,
    players: 6,
    max: 8,
    locked: true,
    mode: 'p2p',
    tags: ['写实', '专家', '语音'],
    voice: true,
  },
  {
    id: 'r7',
    code: 'Z9C-5HY',
    name: '饥荒 冬季前建家',
    game: 'dontstarve',
    host: '汤圆',
    hostColor: '#c084fc',
    region: '东京',
    ping: 64,
    players: 2,
    max: 6,
    locked: false,
    mode: 'relay',
    tags: ['无 mod', '语音'],
    voice: false,
  },
  {
    id: 'r8',
    code: 'F2R-6JW',
    name: '幻兽帕鲁 专用服',
    game: 'palworld',
    host: 'Kite',
    hostColor: '#38bdf8',
    region: '新加坡',
    ping: 82,
    players: 9,
    max: 16,
    locked: false,
    mode: 'relay',
    tags: ['专用服', '长期'],
    voice: false,
  },
]

export const FRIENDS: {
  id: string
  name: string
  initial: string
  color: string
  status: 'online' | 'in-room' | 'away' | 'offline'
  detail: string
  ping?: number
}[] = [
  { id: 'f1', name: '白露', initial: '白', color: '#8b7bff', status: 'in-room', detail: '艾尔登法环 · AQ7-3M2', ping: 12 },
  { id: 'f2', name: 'Mochi', initial: 'M', color: '#f472b6', status: 'online', detail: '大厅中', ping: 28 },
  { id: 'f3', name: '老陈', initial: '陈', color: '#34d399', status: 'in-room', detail: '星露谷物语 · T8H-4LR', ping: 36 },
  { id: 'f4', name: 'Nyx', initial: 'N', color: '#22d3ee', status: 'in-room', detail: '泰拉瑞亚 · W3N-7QA', ping: 22 },
  { id: 'f5', name: '汤圆', initial: '汤', color: '#c084fc', status: 'away', detail: '15 分钟前在线' },
  { id: 'f6', name: 'DoctorK', initial: 'D', color: '#ef4444', status: 'online', detail: '大厅中', ping: 15 },
  { id: 'f7', name: 'Kite', initial: 'K', color: '#38bdf8', status: 'offline', detail: '昨天 23:41' },
  { id: 'f8', name: '红石搬运工', initial: '红', color: '#fbbf24', status: 'offline', detail: '周三' },
]

export const ME = {
  id: 'me',
  name: '北岛',
  initial: '北',
  color: '#7c9cff',
  device: 'DESKTOP-9F3K',
  virtualIp: '10.42.0.2',
  nat: '全锥形 NAT (A)',
  upnp: true,
  ipv6: true,
  region: '上海',
  code: 'AQ7-3M2',
}

export const MEMBERS: Member[] = [
  { id: 'me', name: '北岛（我）', initial: '北', color: '#7c9cff', role: 'host', voice: 'speaking', ping: 0, device: 'DESKTOP-9F3K', volume: 100 },
  { id: 'f1', name: '白露', initial: '白', color: '#8b7bff', role: 'guest', voice: 'on', ping: 12, device: 'BAILU-PC', volume: 120 },
  { id: 'f3', name: '老陈', initial: '陈', color: '#34d399', role: 'guest', voice: 'muted', ping: 36, device: 'MacBook Pro', volume: 90 },
  { id: 'f4', name: 'Nyx', initial: 'N', color: '#22d3ee', role: 'guest', voice: 'on', ping: 22, device: 'NYX-RIG', volume: 105 },
]

export type ChatMessage = { id: string; author: string; initial: string; color: string; text: string; time: string; self?: boolean }

export const CHAT: ChatMessage[] = [
  { id: 'c1', author: '白露', initial: '白', color: '#8b7bff', text: '房间开好了，虚拟 IP 已经发你，直接连 10.42.0.2 就行', time: '21:02' },
  { id: 'c2', author: '老陈', initial: '陈', color: '#34d399', text: '我这边显示直连，延迟 36，比上次稳', time: '21:03' },
  { id: 'c3', author: '北岛', initial: '北', color: '#7c9cff', text: '语音我开了降噪，键盘声应该听不到了', time: '21:03', self: true },
  { id: 'c4', author: 'Nyx', initial: 'N', color: '#22d3ee', text: '等我两分钟，游戏在更新 1.2G', time: '21:05' },
  { id: 'c5', author: '白露', initial: '白', color: '#8b7bff', text: '好，先在大厅等人齐', time: '21:05' },
]

export const TUNNEL_EVENTS = [
  { id: 't1', time: '21:01:52', text: '虚拟网卡 tessara0 已就绪 · 10.42.0.2/24', tone: 'ok' as const },
  { id: 't2', time: '21:01:53', text: 'NAT 类型探测：全锥形（A），支持打洞', tone: 'ok' as const },
  { id: 't3', time: '21:01:54', text: '与节点 上海 · SHA-3 握手完成，RTT 12 ms', tone: 'ok' as const },
  { id: 't4', time: '21:01:55', text: '直连打洞成功，流量已绕过中继', tone: 'ok' as const },
  { id: 't5', time: '21:02:10', text: '白露 加入房间，分配 10.42.0.3', tone: 'ok' as const },
  { id: 't6', time: '21:02:41', text: '老陈 的网络波动 240 ms，已回退到中继转发', tone: 'warn' as const },
  { id: 't7', time: '21:03:02', text: '端口映射 7777/UDP → 10.42.0.2 生效', tone: 'ok' as const },
  { id: 't8', time: '21:05:18', text: '丢包 0.2%，抖动 3 ms，链路健康', tone: 'ok' as const },
]

/** 房间列表右上角的“活跃度”曲线（近 24 个采样点）。 */
export const ROOM_ACTIVITY = [18, 22, 19, 26, 31, 28, 34, 41, 38, 44, 49, 46, 52, 58, 55, 61, 67, 64, 70, 66, 72, 69, 75, 78]

/** 隧道吞吐（上/下行，近 32 个采样点，Mbps）。 */
export const THROUGHPUT_UP = [2.1, 2.4, 2.2, 3.1, 3.4, 3.0, 3.8, 4.2, 3.9, 4.6, 5.1, 4.8, 5.4, 5.9, 5.5, 6.2, 6.8, 6.4, 7.1, 7.6, 7.2, 7.9, 8.4, 8.0, 8.6, 9.1, 8.7, 9.4, 9.8, 9.3, 9.9, 10.4]
export const THROUGHPUT_DOWN = [4.2, 4.8, 4.5, 5.9, 6.4, 6.0, 7.2, 7.8, 7.4, 8.6, 9.2, 8.8, 9.9, 10.6, 10.1, 11.4, 12.2, 11.7, 12.8, 13.4, 12.9, 14.1, 14.8, 14.2, 15.3, 16.1, 15.6, 16.8, 17.4, 16.9, 17.9, 18.6]

export const PORTS = [
  { id: 'p1', local: 7777, proto: 'UDP' as const, target: '10.42.0.2', note: '泰拉瑞亚' },
  { id: 'p2', local: 25565, proto: 'TCP' as const, target: '10.42.0.2', note: '我的世界' },
  { id: 'p3', local: 27015, proto: 'UDP' as const, target: '10.42.0.3', note: '求生之路 2' },
]

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 房间码统一写成 XXX-XXX：大写、去掉易混淆字符。 */
export function normalizeCode(raw: string): string {
  const clean = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6)
  return clean.length > 3 ? `${clean.slice(0, 3)}-${clean.slice(3)}` : clean
}

export function isCompleteCode(code: string): boolean {
  return /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(code)
}

export function randomCode(): string {
  let out = ''
  for (let i = 0; i < 6; i += 1) out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]
  return `${out.slice(0, 3)}-${out.slice(3)}`
}

export function pingTone(ping: number): 'good' | 'ok' | 'bad' {
  if (ping <= 35) return 'good'
  if (ping <= 90) return 'ok'
  return 'bad'
}

export const PING_TONE_COLOR: Record<'good' | 'ok' | 'bad', string> = {
  good: '#34d399',
  ok: '#fbbf24',
  bad: '#f87171',
}
