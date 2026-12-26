/** 全局应用状态：本地身份、偏好、当前房间会话、大厅列表、好友、通知与日志。 */
import type { Route } from '../app/router'
import { defaultVoiceOptions, type VoiceDevices, type VoiceOptions, type VoiceStats } from '../voice/session'
import type { ChatMessage, DiagStep, Friend, Member, Notice, Port, Room } from '../data/types'
import type { InviteInfo, JoinRequestInfo, MeshConfig, PeerInfo, VersionInfo } from './api'
import type { LogEntry } from './log'
import type { LinkState, RemoteProfile } from './peer'
import { loadProfile, type Profile } from './profile'
import type { RelayPreference } from './signaling'
import { readJson } from './storage'
import { createStore } from './store'

export interface Prefs {
  theme: 'dark' | 'light'
  tint: 'auto' | 'cool' | 'warm'
  /** 是否启用自定义背景图（图片本体在 IndexedDB 里）。 */
  backgroundImage: boolean
  /** 背景图上盖的暗色遮罩 0–80（%）。 */
  backgroundDim: number
  reduceMotion: boolean
  notifications: boolean
  showPing: boolean
  relay: RelayPreference
  defaultVoice: boolean
  defaultFriendsOnly: boolean
  autoAcceptInvites: boolean
  copyCodeOnCreate: boolean
  autostart: boolean
  tray: boolean
  /** 动作 → 键位（形如 Ctrl+Shift+M）。 */
  shortcuts: Record<string, string>
  voice: VoiceOptions
  ports: Port[]
  recentCodes: string[]
  /** 游戏 id → 本机可执行文件路径（桌面端启动游戏用）。 */
  gamePaths: Record<string, string>
}

export const defaultPrefs: Prefs = {
  theme: 'dark',
  tint: 'auto',
  backgroundImage: false,
  backgroundDim: 35,
  reduceMotion: false,
  notifications: true,
  showPing: true,
  relay: 'auto',
  defaultVoice: true,
  defaultFriendsOnly: false,
  autoAcceptInvites: false,
  copyCodeOnCreate: true,
  autostart: false,
  tray: true,
  shortcuts: {
    ptt: 'V',
    mute: 'Ctrl+Shift+M',
    deafen: 'Ctrl+Shift+D',
    voice: 'Ctrl+Shift+V',
    invite: 'Ctrl+Shift+I',
    copy: 'Ctrl+Shift+C',
    window: 'Ctrl+Shift+T',
  },
  voice: defaultVoiceOptions,
  ports: [],
  recentCodes: [],
  gamePaths: {},
}

export function loadPrefs(): Prefs {
  const stored = readJson<Partial<Prefs> | null>('prefs', null)
  if (!stored) return { ...defaultPrefs }
  const voice = { ...defaultPrefs.voice, ...(stored.voice ?? {}) }
  // 旧版的默认语音激活阈值是 58（约 -25 dB），对不少麦克风偏高，说话会被切得断断续续；
  // 这恰好等于旧默认值的设置自动迁到新默认值（自己调过的其它数值不动）。
  if (stored.voice?.sensitivity === 58) voice.sensitivity = defaultPrefs.voice.sensitivity
  return {
    ...defaultPrefs,
    ...stored,
    shortcuts: { ...defaultPrefs.shortcuts, ...(stored.shortcuts ?? {}) },
    voice,
    ports: Array.isArray(stored.ports) ? stored.ports : [],
    recentCodes: Array.isArray(stored.recentCodes) ? stored.recentCodes : [],
    gamePaths: stored.gamePaths ?? {},
  }
}

export interface VoiceSnapshot {
  state: 'idle' | 'starting' | 'on' | 'failed'
  error: string
  options: VoiceOptions
  stats: VoiceStats
  supported: boolean
}

export interface EngineTunnel {
  /** 对端是原生引擎时才有可启停的转发。 */
  supported: boolean
  on: boolean
  detail: string
}

export interface SessionSnapshot {
  code: string
  publicRoomId: string
  peerId: string
  room: Room
  /** 本机是不是房间创建者（只有创建者能改房间规则与游戏）。 */
  isHost: boolean
  link: LinkState
  linkError: string
  /** 用户手动断开了链路（隧道页的「滑动断开」）。 */
  disconnected: boolean
  joining: boolean
  rtt: number
  members: Member[]
  peers: PeerInfo[]
  chat: ChatMessage[]
  remoteProfile: RemoteProfile | null
  remoteMuted: boolean
  engineTunnel: EngineTunnel
  voice: VoiceSnapshot
  /** 上下行吞吐采样（kbps），各最多 60 个点。 */
  throughput: { up: number[]; down: number[] }
  /** 链路 RTT 的最近 16 个采样（毫秒）。 */
  rttHistory: number[]
  /** 正在本地试听麦克风。 */
  monitoring: boolean
  frames: { sealed: number; opened: number; dropped: number }
  startedAt: number
  diagRunning: boolean
}

export interface AppState {
  ready: boolean
  route: Route
  profile: Profile
  prefs: Prefs
  session: SessionSnapshot | null
  /** 高频变化的一组数值（10 Hz），与结构状态分开，避免整页重画。 */
  meters: { local: number; remote: number; up: number; down: number; speaking: boolean }
  rooms: Room[]
  roomsLoading: boolean
  roomsError: string
  /** 好友 / 在线状态不可用时的说明（旧版后端没有这个端点）。 */
  socialError: string
  /** 大厅按游戏筛选（搜索里选游戏时设置）。 */
  lobbyGame: string | null
  friends: Friend[]
  invites: InviteInfo[]
  requests: JoinRequestInfo[]
  notices: Notice[]
  stats: { online: number; rooms: number; avgPing: number }
  backend: { reachable: boolean; latency: number; history: number[]; config: MeshConfig | null; version: VersionInfo | null; error: string }
  desktop: { available: boolean; deviceName: string; maximized: boolean; platform: 'browser' | 'desktop' | 'android' }
  /** 服务器地址（安卓壳与分离部署用；空串表示与页面同源）。 */
  server: string
  devices: VoiceDevices
  /** 隧道页的诊断时间轴。 */
  timeline: DiagStep[]
  /** 两个中继端点最近一次测速的结果（毫秒，-1 表示不可达，0 表示没配置或还没测）。 */
  relayLatency: { cf: number; self: number }
  log: LogEntry[]
}

export const app = createStore<AppState>({
  ready: false,
  route: 'lobby',
  profile: loadProfile(),
  prefs: loadPrefs(),
  session: null,
  meters: { local: 0, remote: 0, up: 0, down: 0, speaking: false },
  rooms: [],
  roomsLoading: false,
  roomsError: '',
  socialError: '',
  lobbyGame: null,
  friends: [],
  invites: [],
  requests: [],
  notices: [],
  stats: { online: 0, rooms: 0, avgPing: 0 },
  backend: { reachable: false, latency: 0, history: [], config: null, version: null, error: '' },
  desktop: { available: false, deviceName: '', maximized: false, platform: 'browser' },
  server: '',
  devices: { inputs: [], outputs: [] },
  timeline: [],
  relayLatency: { cf: 0, self: 0 },
  log: [],
})
