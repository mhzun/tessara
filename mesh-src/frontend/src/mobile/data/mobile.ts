/**
 * 移动端（手机 / 平板）独有的演示数据。
 *
 * 桌面版的 `mock.ts` 保持原样：它是与后端契约对齐的那份数据。这里只放
 * 移动端才有概念的东西——系统 VPN 授权、局域网房间发现、蓝牙耳机、
 * 桌面主机遥控、通知——真实实现时由 `API.md` 里的移动端接口替换。
 */

export type VpnState = 'off' | 'authorizing' | 'on' | 'error'

/** 系统 VPN 的授权与状态。iOS 走 NetworkExtension 描述文件，Android 走 VpnService 弹窗。 */
export const VPN = {
  /** iOS 需要用户在系统设置里安装一次描述文件；Android 每次新建隧道都要点一次允许。 */
  iosProfile: { installed: true, name: 'Tessara 隧道', expires: '2027-03-01' },
  androidConsent: { remembered: true, lastPrompt: '今天 09:12' },
  mtu: 1380,
  dns: '10.42.0.1',
  /** 系统里显示的隧道名。 */
  interfaceName: 'Tessara',
  routes: ['10.42.0.0/24'],
  /** 非虚拟网段的流量是否走本地：移动端默认只代理房间网段，省电。 */
  splitTunnel: true,
}

/** 房间网段里被发现的局域网游戏（mDNS / SSDP / 端口探测）。 */
export type Discovery = {
  id: string
  game: string
  short: string
  from: string
  to: string
  host: string
  ip: string
  port: number
  proto: 'TCP' | 'UDP'
  ping: number
  /** 手机端能否直接加入：部分游戏没有移动版。 */
  joinable: boolean
}

export const DISCOVERIES: Discovery[] = [
  {
    id: 'd1',
    game: '我的世界 · 基岩版',
    short: 'MC',
    from: '#79c47a',
    to: '#3a6b32',
    host: '白露',
    ip: '10.42.0.3',
    port: 19132,
    proto: 'UDP',
    ping: 12,
    joinable: true,
  },
  {
    id: 'd2',
    game: '泰拉瑞亚 · 移动版',
    short: 'TR',
    from: '#4cc9f0',
    to: '#1d5f7a',
    host: 'Nyx',
    ip: '10.42.0.4',
    port: 7777,
    proto: 'TCP',
    ping: 22,
    joinable: true,
  },
  {
    id: 'd3',
    game: '星露谷物语（仅桌面）',
    short: 'SDV',
    from: '#7bc96f',
    to: '#2f6b3a',
    host: '老陈',
    ip: '10.42.0.5',
    port: 24642,
    proto: 'TCP',
    ping: 36,
    joinable: false,
  },
]

/** 可被手机遥控的桌面主机。 */
export const HOST = {
  name: 'DESKTOP-9F3K',
  os: 'Windows 11 24H2',
  app: 'Tessara 0.9.4',
  ip: '10.42.0.2',
  online: true,
  game: '艾尔登法环',
  gameRunning: true,
  cpu: 42,
  gpu: 68,
  /** 手机端能做的操作。 */
  actions: ['启动游戏', '关闭游戏', '断开隧道', '锁定房间'],
}

export type PairedDevice = {
  id: string
  name: string
  kind: 'phone' | 'tablet' | 'desktop'
  os: string
  detail: string
  current?: boolean
  online: boolean
  battery?: number
}

export const PAIRED: PairedDevice[] = [
  { id: 'p1', name: 'iPhone 16 Pro', kind: 'phone', os: 'iOS 26.2', detail: '本机 · 5G', current: true, online: true, battery: 76 },
  { id: 'p2', name: 'iPad Air 11"', kind: 'tablet', os: 'iPadOS 26.2', detail: '同账号 · Wi-Fi', online: true, battery: 92 },
  { id: 'p3', name: 'DESKTOP-9F3K', kind: 'desktop', os: 'Windows 11', detail: '房主 · 上海', online: true },
]

/** 蓝牙 / 有线耳机。移动端要能选「通话」还是「媒体」通道。 */
export const AUDIO_ROUTES = [
  { id: 'speaker', label: '手机听筒 / 扬声器', detail: '内置 · 单声道', kind: 'builtin' as const },
  { id: 'airpods', label: 'AirPods Pro 2', detail: '蓝牙 · 通话通道 · 电量 84%', kind: 'bluetooth' as const },
  { id: 'usb', label: 'USB-C 声卡', detail: '有线 · 48 kHz', kind: 'wired' as const },
]

export const MOBILE_NOTICES = [
  { id: 'm1', title: '白露 邀请你加入「幽影树之夜」', detail: '房间码 AQ7-3M2 · 3/8 人', time: '2 分钟前', tone: 'good' as const },
  { id: 'm2', title: '桌面主机 已启动艾尔登法环', detail: 'DESKTOP-9F3K · 可以开始联机了', time: '5 分钟前', tone: 'good' as const },
  { id: 'm3', title: '系统 VPN 在后台被关闭', detail: 'iOS 省电模式会回收隧道，已自动重连', time: '12 分钟前', tone: 'warn' as const },
  { id: 'm4', title: '电量低于 20% 时将关闭隧道', detail: '可在「网络」里改成始终开启', time: '今天 09:20', tone: 'idle' as const },
]

/** 通知权限、麦克风权限等——移动端必须在 UI 里讲清楚什么时候会弹系统框。 */
export const PERMISSIONS = [
  { id: 'vpn', label: '系统 VPN', detail: '建立 10.42.0.0/24 隧道', state: 'granted' as const },
  { id: 'mic', label: '麦克风', detail: '语音频道收音', state: 'granted' as const },
  { id: 'local', label: '本地网络', detail: 'iOS 需要此项才能发现房间内的主机', state: 'prompt' as const },
  { id: 'notify', label: '通知', detail: '邀请、好友上线、隧道掉线', state: 'granted' as const },
  { id: 'battery', label: '后台运行', detail: '锁屏后保持隧道与语音', state: 'limited' as const },
]

export const SHORTCUT_TIPS = [
  { label: '长按房间卡片', detail: '快速复制房间码' },
  { label: '下拉房间列表', detail: '刷新在线房间' },
  { label: '双击顶部状态条', detail: '滚回顶部' },
  { label: '摇一摇', detail: '打开诊断日志（可在设置关闭）' },
]
