/**
 * 动作层：界面只调用这里的函数，所有副作用（网络、会话、桌面壳、本地存储、提示）都集中在此。
 */
import { toast } from '@/components/liquid-glass/glass-toast'

import type { Route } from '../app/router'
import { linkLabel, pathLabel } from '../app/labels'
import { clockSeconds, gameById, prettyCode } from '../data/catalog'
import type { DiagStep, Notice, Port, Room } from '../data/types'
import { desktop } from '../desktop/bridge'
import { BrowserVoiceSession, playStandaloneTone, type VoiceOptions } from '../voice/session'
import * as api from './api'
import { apiBase, APP_VERSION, DEFAULT_API_BASE, setApiBase } from './config'
import { configured, endpoints, httpBase, setEndpoints, type EndpointId } from './endpoints'
import { clearLog, getLog, log, subscribeLog } from './log'
import { initialOf, loadProfile, saveProfile, type Profile } from './profile'
import { MeshSession, mapRoom, type Meters, type NoticeInput } from './session'
import type { RelayPreference } from './signaling'
import { app, loadPrefs, type Prefs } from './state'
import { blobDelete, blobSet, readJson, writeJson } from './storage'

const ROUTES: Route[] = ['lobby', 'room', 'tunnel', 'voice', 'settings']
const BACKGROUND_KEY = 'background'

let session: MeshSession | null = null
let started = false
const seenInvites = new Set<string>()
const seenRequests = new Set<string>()

function message(error: unknown): string {
  if (error instanceof api.ApiError) return error.message
  return error instanceof Error ? error.message : String(error)
}

function card(): api.UserCard {
  const { id, name, color, device, avatar } = app.get().profile
  return { id, name, color, device, avatar }
}

/** 旧版后端没有房间注册表：创建 / 按码查询只返回房间码、公开房间号与名册，这时在本机合成一份最小的房间信息。 */
function fallbackRoom(code: string, info: { publicRoomId?: string; peers?: api.PeerInfo[] }): Room {
  return {
    id: info.publicRoomId ?? api.publicRoomId(code),
    code,
    name: `房间 ${code.slice(0, 4)}`,
    game: null,
    host: '',
    hostId: '',
    hostColor: '#7c9cff',
    region: 'CF 中继',
    ping: 0,
    players: info.peers?.length ?? 1,
    max: api.MAX_PEERS,
    locked: false,
    mode: 'relay',
    tags: [],
    voice: true,
    createdAt: Date.now(),
  }
}

/** 端点不存在（后端还是旧版）：当作「功能未开通」而不是「后端不可达」。 */
function isMissingEndpoint(error: unknown): boolean {
  return error instanceof api.ApiError && (error.status === 404 || error.status === 405)
}

function savePrefs(prefs: Prefs): void {
  writeJson('prefs', prefs)
}

function setPrefs(patch: Partial<Prefs>): void {
  const prefs = { ...app.get().prefs, ...patch }
  app.set({ prefs })
  savePrefs(prefs)
}

/**
 * 同一个浏览器的其它窗口改了设置或身份：立刻同步过来。
 * 不同步的话，旧窗口里任何一次保存都会用内存里的旧值把新值盖回去（用户在 A 窗口改了连接方式，
 * B 窗口一点别的设置就悄悄恢复原样）。
 */
function watchStorage(): void {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === 'tessara.prefs') {
      const prefs = loadPrefs()
      const previous = app.get().prefs.relay
      app.set({ prefs })
      applyTheme(prefs.theme)
      applyTint(prefs.tint)
      applyMotion(prefs.reduceMotion)
      // 另一个窗口换了连接方式：房间里的链路也要跟着换，否则两边连的不是同一个服务器。
      if (session && prefs.relay !== previous) {
        void session.switchRelay(prefs.relay).catch((error) => toast.error('切换连接方式失败', { description: message(error) }))
      }
    }
    if (event.key === null || event.key === 'tessara.profile') {
      const profile = loadProfile()
      app.set({ profile })
      void session?.updateLocalProfile(profile)
    }
  })
}

/* ── 启动 ───────────────────────────────────────────────────────────────── */

export async function initApp(): Promise<void> {
  if (started) return
  started = true

  // 路由：hash ↔ 仓库
  const readRoute = (): Route => {
    const raw = window.location.hash.replace(/^#\/?/, '')
    return (ROUTES as string[]).includes(raw) ? (raw as Route) : 'lobby'
  }
  app.set({ route: readRoute() })
  window.addEventListener('hashchange', () => app.set({ route: readRoute() }))

  subscribeLog(() => app.set({ log: getLog().slice(-200) }))

  applyTheme(app.get().prefs.theme)
  applyTint(app.get().prefs.tint)
  applyMotion(app.get().prefs.reduceMotion)

  // 壳里没有同源：先把服务器地址应用到接口层与端点表（设置里保存的优先，其次是构建时的默认值）。
  const server = readJson<string>('server', '') || DEFAULT_API_BASE
  if (server) {
    setApiBase(server)
    setEndpoints({ self: server })
  }
  app.set({ server })

  await desktop.init()
  if (desktop.available) {
    const deviceName = await desktop.deviceName().catch(() => '')
    app.set((state) => ({ desktop: { ...state.desktop, available: true, deviceName, platform: desktop.platform } }))
    if (deviceName && app.get().profile.device === '浏览器') void updateProfile({ device: deviceName })
    if (desktop.platform === 'desktop') {
      await desktop.setTray(app.get().prefs.tray).catch(() => undefined)
      await desktop.setAutostart(app.get().prefs.autostart).catch(() => undefined)
      desktop.onShortcut = (action, pressed) => runShortcut(action, pressed)
      await desktop.registerShortcuts(app.get().prefs.shortcuts).catch(() => undefined)
    } else {
      // 安卓：后台保活的常驻通知需要通知权限；麦克风等进房间时再要。
      void desktop.requestPermissions(['notifications']).catch(() => undefined)
    }
  }

  window.addEventListener('keydown', (event) => onKey(event, true))
  window.addEventListener('keyup', (event) => onKey(event, false))
  navigator.mediaDevices?.addEventListener?.('devicechange', () => void refreshDevices())
  watchStorage()

  void refreshBackend()
  void refreshDevices()
  void refreshRooms()
  void pollPresence()
  void measureRelays()
  window.setInterval(() => void pollPresence(), 20000)
  window.setInterval(() => void refreshRooms(true), 30000)

  // 供自动化验收读取的只读快照（不含任何密钥），并暴露桌面桥接以便驱动托盘与端口映射。
  ;(window as unknown as { __tessara?: unknown }).__tessara = {
    desktop,
    snapshot: () => {
      const state = app.get()
      return {
        version: APP_VERSION,
        ready: state.ready,
        route: state.route,
        profile: { ...state.profile, avatar: state.profile.avatar ? '<data-url>' : null },
        prefs: { ...state.prefs, voice: { ...state.prefs.voice } },
        session: state.session,
        meters: state.meters,
        rooms: state.rooms.length,
        stats: state.stats,
        friends: state.friends.length,
        notices: state.notices.length,
        backend: state.backend,
        server: state.server,
        desktop: state.desktop,
        devices: { inputs: state.devices.inputs.length, outputs: state.devices.outputs.length },
        relayLatency: state.relayLatency,
        timeline: state.timeline,
        log: getLog().slice(-40).map((entry) => entry.message),
      }
    },
  }

  app.set({ ready: true })

  if (desktop.platform === 'android') {
    void applyDeepLink()
    // 应用已在运行时点开深链不会触发任何页面事件：亮屏时定期问一次（一次 IPC 调用，开销可忽略）。
    window.setInterval(() => {
      if (document.visibilityState === 'visible') void applyDeepLink()
    }, 3000)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void applyDeepLink()
    })
  }
}

export function navigate(route: Route): void {
  const target = `#/${route}`
  if (window.location.hash !== target) window.location.hash = target
  app.set({ route })
}

/** 从扫码结果或深链里取出房间码：既支持纯房间码，也支持带房间码的链接。 */
export function extractRoomCode(text: string): string | null {
  const direct = api.normalizeRoom(text)
  if (direct) return direct
  // 链接（tessara://join/房间码、https://…/join/房间码）：按分隔符切开，从最后一段往前试。
  for (const segment of text.split(/[\s/?#&]+/).reverse()) {
    const code = api.normalizeRoom(segment)
    if (code) return code
  }
  // 夹在一段文字里的房间码：滑窗找 16 个连续字母数字。
  const upper = text.toUpperCase()
  for (let index = 0; index + 16 <= upper.length; index++) {
    const candidate = api.normalizeRoom(upper.slice(index, index + 16))
    if (candidate) return candidate
  }
  return null
}

/** 安卓深链：取走 `tessara://join/房间码` 并直接加入房间；没有待处理的深链就什么都不做。 */
let deepLinkBusy = false
async function applyDeepLink(): Promise<void> {
  if (desktop.platform !== 'android' || deepLinkBusy) return
  deepLinkBusy = true
  try {
    const url = await desktop.deepLink()
    if (!url) return
    const code = extractRoomCode(url)
    if (!code) {
      toast.warning('链接里没有房间码', { description: url })
      return
    }
    await joinRoom(code)
  } finally {
    deepLinkBusy = false
  }
}

/* ── 外观 ───────────────────────────────────────────────────────────────── */

function applyTheme(theme: Prefs['theme']): void {
  document.documentElement.dataset.theme = theme
}

function applyTint(tint: Prefs['tint']): void {
  const root = document.documentElement
  if (tint === 'auto') root.style.removeProperty('--glass-tint')
  else root.style.setProperty('--glass-tint', tint === 'cool' ? '#e8eeff' : '#fff1e2')
}

function applyMotion(reduce: boolean): void {
  document.documentElement.dataset.motion = reduce ? 'reduced' : 'full'
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  setPrefs({ [key]: value } as Partial<Prefs>)
  if (key === 'theme') applyTheme(value as Prefs['theme'])
  if (key === 'tint') applyTint(value as Prefs['tint'])
  if (key === 'reduceMotion') applyMotion(value as boolean)
  if (key === 'tray') void desktop.setTray(value as boolean).catch(() => undefined)
  if (key === 'autostart') {
    void desktop
      .setAutostart(value as boolean)
      .then(() => toast.success((value as boolean) ? '已开启开机自启' : '已关闭开机自启'))
      .catch((error) => toast.error('开机自启设置失败', { description: message(error) }))
  }
  if (key === 'relay') log('info', `中继偏好：${String(value)}`)
}

export async function setBackgroundImage(file: File): Promise<void> {
  if (!file.type.startsWith('image/')) {
    toast.error('不是图片文件', { description: '支持 PNG / JPG / WebP / GIF' })
    return
  }
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas 2d 不可用')
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88))
    if (!blob) throw new Error('图片编码失败')
    await blobSet(BACKGROUND_KEY, blob)
    setPrefs({ backgroundImage: true })
    window.dispatchEvent(new CustomEvent('tessara:background'))
    toast.success('背景已更换', { description: `${canvas.width}×${canvas.height} · ${Math.round(blob.size / 1024)} KB` })
  } catch (error) {
    toast.error('背景设置失败', { description: message(error) })
  }
}

export async function clearBackgroundImage(): Promise<void> {
  await blobDelete(BACKGROUND_KEY)
  setPrefs({ backgroundImage: false })
  window.dispatchEvent(new CustomEvent('tessara:background'))
  toast('已恢复极光背景')
}

export const backgroundKey = BACKGROUND_KEY

/* ── 本机身份 ───────────────────────────────────────────────────────────── */

export async function updateProfile(patch: Partial<Profile>): Promise<void> {
  const profile = { ...app.get().profile, ...patch }
  saveProfile(profile)
  app.set({ profile })
  await session?.updateLocalProfile(profile)
  await pollPresence()
}

export function setProfileName(name: string): void {
  void updateProfile({ name: name.trim() })
  toast.success('昵称已保存', { description: '房间里的对端会看到新昵称' })
}

/* ── 后端 / 大厅 ────────────────────────────────────────────────────────── */

async function refreshBackend(): Promise<void> {
  const started = performance.now()
  try {
    const [config, version] = await Promise.all([api.getConfig(), api.getVersion().catch(() => null)])
    // 中继端点以运行时的这份为准：同一份构建放到哪台服务器上，就用哪台服务器配置的 Worker。
    setEndpoints(config.relay)
    app.set((state) => ({
      backend: { ...state.backend, reachable: true, latency: Math.round(performance.now() - started), config, version, error: '' },
    }))
  } catch (error) {
    app.set((state) => ({ backend: { ...state.backend, reachable: false, error: message(error) } }))
  }
}

/* ── 服务器地址（安卓壳与前后端分离部署） ───────────────────────────────── */

/** 规整用户填的服务器地址：没写协议就按 https 补上，去掉结尾的斜杠。 */
export function normalizeServer(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  return withScheme.replace(/\/+$/, '')
}

/** 切换服务器：先连一下确认可用再保存；连不上就原样退回。 */
export async function setServer(raw: string): Promise<boolean> {
  const url = normalizeServer(raw)
  if (!url) {
    toast.error('服务器地址不完整', { description: '填 http(s):// 开头的地址，例如 https://api.example.com' })
    return false
  }
  if (session) await leaveRoom()
  const previous = apiBase()
  setApiBase(url)
  setEndpoints({ self: url })
  app.set({ server: url })
  await refreshBackend()
  if (!app.get().backend.reachable) {
    const reason = app.get().backend.error || '连不上这个服务器'
    setApiBase(previous)
    endpoints.self = previous
    app.set({ server: previous })
    toast.error('连不上这个服务器', { description: reason })
    return false
  }
  writeJson('server', url)
  toast.success('服务器已切换', { description: url })
  void refreshRooms(true)
  void pollPresence()
  void measureRelays()
  return true
}

export async function refreshRooms(silent = false): Promise<void> {
  if (!silent) app.set({ roomsLoading: true })
  const started = performance.now()
  try {
    const result = await api.listRooms({ userId: app.get().profile.id })
    const rooms = result.rooms.map(mapRoom)
    const pings = rooms.map((room) => room.ping).filter((ping) => ping > 0)
    const latency = Math.round(performance.now() - started)
    app.set({
      rooms,
      roomsLoading: false,
      roomsError: '',
      stats: {
        online: result.online,
        rooms: result.total,
        avgPing: pings.length > 0 ? Math.round(pings.reduce((sum, ping) => sum + ping, 0) / pings.length) : 0,
      },
    })
    app.set((state) => ({ backend: { ...state.backend, reachable: true, latency, error: '', history: [...state.backend.history, latency].slice(-24) } }))
  } catch (error) {
    if (isMissingEndpoint(error)) {
      app.set({ rooms: [], roomsLoading: false, roomsError: '当前后端还没有房间列表（需要部署新版后端）' })
      return
    }
    app.set({ roomsLoading: false, roomsError: message(error) })
    app.set((state) => ({ backend: { ...state.backend, reachable: false, error: message(error) } }))
  }
}

async function pollPresence(): Promise<void> {
  const current = session?.code ?? null
  try {
    const result = await api.presence(card(), current)
    app.set({
      friends: result.friends.map((friend) => ({
        id: friend.id,
        name: friend.name,
        initial: friend.initial || initialOf(friend.name),
        color: friend.color,
        avatar: friend.avatar ?? null,
        status: friend.status,
        detail: friend.detail,
        room: friend.room,
      })),
      invites: result.invites,
      requests: result.requests,
      stats: { ...app.get().stats, online: result.online, rooms: result.rooms },
    })

    for (const invite of result.invites) {
      if (seenInvites.has(invite.id)) continue
      seenInvites.add(invite.id)
      const title = `${invite.fromName} 邀请你加入「${invite.roomName}」`
      const detail = `${prettyCode(invite.room)} · ${gameById(invite.game).name}`
      pushNotice({ title, detail, tone: 'good', action: { kind: 'join', code: invite.room } })
      if (app.get().prefs.autoAcceptInvites) void joinRoom(invite.room)
      else toast(title, { description: `${detail} · 在通知里点「加入」` })
    }

    for (const request of result.requests) {
      if (seenRequests.has(request.id)) continue
      seenRequests.add(request.id)
      pushNotice({
        title: `${request.fromName} 申请加入「${request.roomName}」`,
        detail: '同意后对方成为你的好友，可以直接进房间',
        tone: 'warn',
        action: { kind: 'accept', userId: request.from, name: request.fromName },
      })
    }
  } catch (error) {
    // 后端不可达时保留上一份好友列表；旧版后端没有这个端点时给出明确提示。
    if (isMissingEndpoint(error)) app.set({ socialError: '当前后端还没有好友与在线状态（需要部署新版后端）' })
  }
}

/* ── 通知 ───────────────────────────────────────────────────────────────── */

export function pushNotice(input: NoticeInput): void {
  if (!app.get().prefs.notifications && input.tone !== 'bad') return
  const notice: Notice = {
    id: `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    title: input.title,
    detail: input.detail,
    time: clockSeconds(),
    tone: input.tone,
    read: false,
    action: input.action,
  }
  app.set((state) => ({ notices: [notice, ...state.notices].slice(0, 40) }))
  // 页面在后台（息屏或切走）时，用安卓的本地通知提醒。
  if (desktop.platform === 'android' && document.visibilityState !== 'visible') {
    void desktop.notify(0, input.title, input.detail).catch(() => undefined)
  }
}

export function markAllNoticesRead(): void {
  app.set((state) => ({ notices: state.notices.map((notice) => ({ ...notice, read: true })) }))
}

export function dismissNotice(id: string): void {
  app.set((state) => ({ notices: state.notices.filter((notice) => notice.id !== id) }))
}

export async function runNoticeAction(notice: Notice): Promise<void> {
  const action = notice.action
  if (!action) return
  dismissNotice(notice.id)
  if (action.kind === 'join') await joinRoom(action.code)
  else if (action.kind === 'accept') await acceptFriend(action.userId, action.name)
  else navigate(action.route)
}

/* ── 房间 ───────────────────────────────────────────────────────────────── */

function rememberCode(code: string): void {
  const recent = [code, ...app.get().prefs.recentCodes.filter((item) => item !== code)].slice(0, 3)
  setPrefs({ recentCodes: recent })
}

/** 安卓常驻通知的文案：房间名 + 链路状态；只在文案变了的时候更新，免得每帧刷通知。 */
let keepAliveText = ''
function syncKeepAlive(room: Room, snapshot: { link: { phase: string; path: string; rtt: number }; disconnected?: boolean }): void {
  if (desktop.platform !== 'android') return
  const link = snapshot.link
  const text = snapshot.disconnected
    ? '已手动断开'
    : link.phase !== 'ready'
      ? '等待对端加入'
      : `${pathLabel(link.path)}${link.rtt > 0 ? ` · ${Math.round(link.rtt)} ms` : ''}`
  if (text === keepAliveText) return
  keepAliveText = text
  void desktop.updateKeepAlive(room.name, text).catch(() => undefined)
}

async function enterRoom(room: Room): Promise<void> {
  if (session) await session.dispose()
  const state = app.get()
  const next = new MeshSession({
    code: room.code,
    room,
    profile: state.profile,
    relay: state.prefs.relay,
    voice: state.prefs.voice,
    ports: () => app.get().prefs.ports,
    onChange: (snapshot) => {
      app.set({ session: snapshot })
      syncKeepAlive(room, snapshot)
    },
    onMeters: (meters: Meters) => app.set({ meters }),
    onNotice: (notice) => pushNotice(notice),
    onVoiceOptions: (options: VoiceOptions) => setPrefs({ voice: options }),
  })
  session = next
  app.set({ session: next.snapshot(), meters: { local: 0, remote: 0, up: 0, down: 0, speaking: false }, timeline: [] })
  rememberCode(room.code)
  navigate('room')
  // 安卓：房间期间用前台服务保活，息屏后连接、语音与端口转发不断。
  keepAliveText = ''
  void desktop.startKeepAlive(room.name, '正在连接…').catch(() => undefined)
  void desktop.requestPermissions(['microphone']).catch(() => undefined)
  // 没加电池白名单的话，国产系统会在息屏后把前台服务杀掉：提醒一次。
  void desktop.isBatteryUnrestricted().then((free) => {
    if (!free) {
      pushNotice({
        title: '后台保活可能失效',
        detail: '在「设置 → 网络与隧道 → 后台保活」里把 Tessara 加入电池白名单',
        tone: 'warn',
        action: { kind: 'route', route: 'settings' },
      })
    }
  })
  next.connect().catch((error) => {
    toast.error('链路建立失败', { description: message(error) })
    pushNotice({ title: '链路建立失败', detail: message(error), tone: 'bad', action: { kind: 'route', route: 'tunnel' } })
  })
}

export async function createRoom(): Promise<boolean> {
  const { profile, prefs } = app.get()
  try {
    const info = await api.createRoom(card(), {
      name: `${profile.name} 的房间`,
      game: null,
      locked: prefs.defaultFriendsOnly,
      voice: prefs.defaultVoice,
    })
    const room = info.room ? mapRoom(info.room) : fallbackRoom(info.code, info)
    if (prefs.copyCodeOnCreate) void navigator.clipboard?.writeText(room.code).catch(() => undefined)
    toast.success('房间已创建', { description: `房间码 ${room.code}${prefs.copyCodeOnCreate ? ' · 已复制到剪贴板' : ''}` })
    await enterRoom(room)
    void refreshRooms(true)
    return true
  } catch (error) {
    toast.error('创建房间失败', { description: message(error) })
    return false
  }
}

export async function joinRoom(raw: string): Promise<boolean> {
  const code = api.normalizeRoom(raw)
  if (!code) {
    toast.error('房间码不完整', { description: '房间码是 4 段 × 4 位字符，例如 ABCD-EFGH-IJKL-MNOP' })
    return false
  }

  try {
    const info = await api.getRoom(code, app.get().profile.id)
    if (!info.exists) {
      toast.warning('房间不存在或已关闭', { description: '确认房间码，或让房主重新创建房间' })
      return false
    }
    if (info.canJoin === false) {
      if (info.reason === 'ROOM_LOCKED') {
        await api.requestJoin(code, card()).catch(() => undefined)
        toast.warning('房间仅限好友加入', { description: '已向房主发送申请，同意后就能进入' })
      } else if (info.reason === 'ROOM_FULL') {
        toast.warning('房间已满', { description: '一个房间最多两台设备' })
      } else {
        toast.warning('暂时无法加入', { description: info.reason || '请稍后再试' })
      }
      return false
    }

    const room = info.room ? mapRoom(info.room) : fallbackRoom(code, info)
    toast.success(`正在加入「${room.name}」`, { description: `${room.code} · ${gameById(room.game).name}` })
    await enterRoom(room)
    return true
  } catch (error) {
    toast.error('无法连接房间', { description: message(error) })
    return false
  }
}

export async function leaveRoom(): Promise<void> {
  if (!session) return
  await session.dispose()
  session = null
  app.set({ session: null, meters: { local: 0, remote: 0, up: 0, down: 0, speaking: false } })
  void desktop.stopKeepAlive().catch(() => undefined)
  navigate('lobby')
  toast('已离开房间', { description: '随时可以再进' })
  void refreshRooms(true)
  void pollPresence()
}

export async function disconnectLink(): Promise<void> {
  if (!session) return
  await session.disconnect()
  toast.warning('隧道已断开', { description: '语音与中继都已停止，房间本身保留' })
}

export async function reconnectLink(): Promise<void> {
  if (!session) return
  try {
    await session.connect()
    toast.success('隧道已重新连接', { description: linkLabel(session.snapshot().link) })
  } catch (error) {
    toast.error('重新连接失败', { description: message(error) })
  }
}

export async function sendChat(text: string): Promise<void> {
  if (!session) return
  const ok = await session.sendChat(text)
  if (!ok) toast.error('消息未发出', { description: '链路还没有就绪' })
}

export function clearChat(): void {
  session?.clearChat()
}

export async function toggleEngineTunnel(): Promise<void> {
  if (!session) return
  const ok = await session.toggleEngineTunnel()
  if (!ok) toast.warning('链路还没有就绪', { description: '对端连上之后才能控制它的转发' })
}

export async function updateRoom(patch: { name?: string; game?: string | null; locked?: boolean; voice?: boolean; note?: string }): Promise<void> {
  if (!session) return
  try {
    await session.updateRoom(patch)
  } catch (error) {
    toast.error('修改房间失败', { description: message(error) })
  }
}

export async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`已复制${label}`, { description: text })
  } catch {
    toast.error('复制失败', { description: '浏览器拒绝了剪贴板访问' })
  }
}

/* ── 语音 ───────────────────────────────────────────────────────────────── */

export async function setVoiceOptions(patch: Partial<VoiceOptions>): Promise<void> {
  if (session) {
    await session.setVoiceOptions(patch)
    return
  }
  setPrefs({ voice: { ...app.get().prefs.voice, ...patch } })
}

export async function refreshDevices(): Promise<void> {
  try {
    app.set({ devices: await BrowserVoiceSession.listDevices() })
  } catch (error) {
    log('warn', `读取设备列表失败：${message(error)}`)
  }
}

export async function retryVoice(): Promise<void> {
  if (!session) return
  await session.stopVoice()
  await session.startVoice()
  const state = session.snapshot().voice
  if (state.state === 'on') toast.success('语音已启动')
  else toast.error('语音启动失败', { description: state.error })
}

export async function playTestTone(): Promise<void> {
  try {
    if (session && session.snapshot().voice.state === 'on') await session.playTone()
    else await playStandaloneTone()
    toast('已播放测试音', { description: '左 → 右 → 中，共 1.2 秒' })
  } catch (error) {
    toast.error('测试音播放失败', { description: message(error) })
  }
}

export function toggleMonitor(): void {
  if (!session || session.snapshot().voice.state !== 'on') {
    toast.warning('语音还没有启动', { description: '进入房间并允许麦克风后才能试听' })
    return
  }
  const next = !session.isMonitoring()
  session.setMonitor(next)
  app.set({ session: session.snapshot() })
  toast(next ? '正在监听麦克风' : '已停止监听', { description: next ? '请戴耳机，避免啸叫' : undefined })
}

/* ── 端口映射 / 游戏 ────────────────────────────────────────────────────── */

export async function addPort(input: { local: number; proto: 'TCP' | 'UDP'; target: string; note: string }): Promise<boolean> {
  const ports = app.get().prefs.ports
  if (ports.some((port) => port.local === input.local && port.proto === input.proto)) {
    toast.error('端口已被占用', { description: `${input.local}/${input.proto} 已经有一条映射` })
    return false
  }
  const port: Port = { id: `pt_${Date.now().toString(36)}`, ...input }
  setPrefs({ ports: [...ports, port] })
  toast.success('端口映射已添加', { description: `${input.local}/${input.proto} → 对端 ${input.target}` })
  await session?.resyncPorts()
  return true
}

export async function removePort(id: string): Promise<void> {
  const port = app.get().prefs.ports.find((item) => item.id === id)
  setPrefs({ ports: app.get().prefs.ports.filter((item) => item.id !== id) })
  if (port) toast(`已删除 ${port.local}/${port.proto} 映射`)
  await session?.resyncPorts()
}

export async function pickGamePath(gameId: string): Promise<void> {
  const path = await desktop.pickFile('exe')
  if (!path) return
  setPrefs({ gamePaths: { ...app.get().prefs.gamePaths, [gameId]: path } })
  toast.success('已设置启动路径', { description: path })
}

export async function launchGame(gameId: string | null): Promise<void> {
  const game = gameById(gameId)
  if (!gameId || game.id !== gameId) {
    toast.warning('先选择游戏', { description: '在房间里选好游戏之后才能启动' })
    return
  }
  if (!desktop.available) {
    toast.warning('浏览器里无法启动游戏', { description: '桌面端可以直接拉起本机的可执行文件' })
    return
  }
  let path = app.get().prefs.gamePaths[gameId]
  if (!path) {
    path = (await desktop.pickFile('exe')) ?? ''
    if (!path) return
    setPrefs({ gamePaths: { ...app.get().prefs.gamePaths, [gameId]: path } })
  }
  try {
    await desktop.launch(path)
    toast.success(`已启动 ${game.name}`, { description: path })
  } catch (error) {
    toast.error('启动失败', { description: message(error) })
  }
}

/* ── 好友 ───────────────────────────────────────────────────────────────── */

export async function addFriend(raw: string): Promise<boolean> {
  const friendId = raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (friendId.length !== 8) {
    toast.error('好友码格式不对', { description: '好友码是 8 位字符，例如 K3M9-P2X7' })
    return false
  }
  if (friendId === app.get().profile.id) {
    toast.error('这是你自己的好友码')
    return false
  }
  try {
    const { friend } = await api.addFriend(app.get().profile.id, friendId)
    toast.success(`已添加 ${friend.name}`, { description: '对方在线时会出现在好友列表' })
    await pollPresence()
    return true
  } catch (error) {
    toast.error('添加好友失败', { description: message(error) })
    return false
  }
}

export async function removeFriend(id: string, name: string): Promise<void> {
  try {
    await api.removeFriend(app.get().profile.id, id)
    toast(`已删除好友 ${name}`)
    await pollPresence()
  } catch (error) {
    toast.error('删除好友失败', { description: message(error) })
  }
}

export async function acceptFriend(userId: string, name: string): Promise<void> {
  try {
    await api.addFriend(app.get().profile.id, userId)
    toast.success(`已同意 ${name} 的申请`, { description: '对方现在可以直接加入你的房间' })
    await pollPresence()
  } catch (error) {
    toast.error('操作失败', { description: message(error) })
  }
}

export async function inviteFriend(id: string, name: string): Promise<void> {
  const current = session
  if (!current) {
    toast.warning('先进入房间', { description: '进入房间后才能邀请好友' })
    return
  }
  try {
    await api.sendInvite(card(), id, current.code)
    toast.success(`已向 ${name} 发送邀请`, { description: '对方打开 Tessara 时会收到通知' })
  } catch (error) {
    toast.error('邀请失败', { description: message(error) })
  }
}

/* ── 快捷键 ─────────────────────────────────────────────────────────────── */

export function setShortcut(action: string, combo: string): void {
  const shortcuts = { ...app.get().prefs.shortcuts, [action]: combo }
  setPrefs({ shortcuts })
  void desktop.registerShortcuts(shortcuts).catch(() => undefined)
  toast.success('按键已更新', { description: combo ? `按下 ${combo}` : '已清除' })
}

function comboOf(event: KeyboardEvent): string {
  const parts: string[] = []
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key
  if (!['Control', 'Alt', 'Shift', 'Meta'].includes(key)) parts.push(key)
  return parts.join('+')
}

function onKey(event: KeyboardEvent, pressed: boolean): void {
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
  const combo = comboOf(event)
  if (!combo) return
  for (const [action, binding] of Object.entries(app.get().prefs.shortcuts)) {
    if (binding !== combo) continue
    if (action !== 'ptt' && !pressed) continue
    if (event.repeat && action !== 'ptt') return
    event.preventDefault()
    runShortcut(action, pressed)
    return
  }
}

function runShortcut(action: string, pressed: boolean): void {
  const current = session
  switch (action) {
    case 'ptt':
      if (current && current.snapshot().voice.options.mode === 'ptt') void current.setVoiceOptions({ pttActive: pressed })
      break
    case 'mute':
      if (pressed && current) void current.setVoiceOptions({ muted: !current.snapshot().voice.options.muted })
      break
    case 'deafen':
      if (pressed && current) void current.setVoiceOptions({ deafened: !current.snapshot().voice.options.deafened })
      break
    case 'voice':
      if (pressed) navigate(app.get().route === 'voice' ? 'room' : 'voice')
      break
    case 'invite':
    case 'copy':
      if (pressed && current) void copyText(current.code, '房间码')
      break
    case 'window':
      if (pressed) void desktop.hideToTray()
      break
    default:
      break
  }
}

/* ── 诊断 / 本地数据 ────────────────────────────────────────────────────── */

export async function runDiagnostics(): Promise<void> {
  if (!session) {
    toast.warning('先进入房间', { description: '诊断需要一条已建立的链路' })
    return
  }
  app.set({ timeline: [] })
  const steps = await session.diagnose()
  for (const step of steps) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 420))
    app.set((state) => ({ timeline: [...state.timeline, step] }))
  }
  const ok = steps.filter((step) => step.tone === 'ok').length
  const warn = steps.filter((step) => step.tone === 'warn').length
  const bad = steps.filter((step) => step.tone === 'bad').length
  if (bad > 0) toast.error('诊断完成', { description: `${ok} 项通过 · ${warn} 项建议关注 · ${bad} 项失败` })
  else toast.success('诊断完成', { description: `${ok} 项通过 · ${warn} 项建议关注` })
}

export function pushTimeline(text: string, tone: DiagStep['tone'] = 'ok'): void {
  app.set((state) => ({ timeline: [...state.timeline, { id: `t_${Date.now()}_${Math.random()}`, time: clockSeconds(), text, tone }] }))
}

export async function exportDiagnostics(): Promise<void> {
  const state = app.get()
  const payload = {
    exportedAt: new Date().toISOString(),
    app: { version: APP_VERSION, api: apiBase() || window.location.origin, relay: endpoints.cf },
    profile: { ...state.profile, avatar: state.profile.avatar ? '<data-url>' : null },
    prefs: state.prefs,
    backend: state.backend,
    session: state.session,
    timeline: state.timeline,
    log: getLog(),
  }
  const text = JSON.stringify(payload, null, 2)
  const name = `tessara-diag-${new Date().toISOString().slice(0, 10)}.json`

  if (desktop.available) {
    const path = await desktop.saveText(name, text).catch(() => null)
    if (path) toast.success('已导出诊断包', { description: path })
    return
  }

  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
  toast.success('已导出诊断包', { description: `${name} · ${Math.round(blob.size / 1024)} KB` })
}

export async function clearCache(): Promise<void> {
  if (session) await session.dispose()
  session = null
  clearLog()
  await blobDelete(BACKGROUND_KEY)
  const prefs = { ...app.get().prefs, recentCodes: [], backgroundImage: false }
  app.set({
    prefs,
    session: null,
    notices: [],
    timeline: [],
    log: [],
    meters: { local: 0, remote: 0, up: 0, down: 0, speaking: false },
  })
  savePrefs(prefs)
  window.dispatchEvent(new CustomEvent('tessara:background'))
  navigate('lobby')
  toast.success('缓存已清除', { description: '房间历史、日志与自定义背景都已删除，昵称与设置保留' })
  void refreshRooms(true)
}

export async function checkUpdate(): Promise<void> {
  const started = performance.now()
  try {
    const version = await api.getVersion()
    app.set((state) => ({ backend: { ...state.backend, reachable: true, version } }))
    const latency = Math.round(performance.now() - started)
    if (version.version === APP_VERSION) {
      toast.success('当前已是最新版本', { description: `${APP_VERSION} · 后端 ${version.protocol} · ${latency} ms` })
    } else {
      toast('发现新版本', { description: `后端 ${version.version} · 本机 ${APP_VERSION}` })
    }
  } catch (error) {
    if (isMissingEndpoint(error)) toast('当前后端没有版本接口', { description: '需要部署新版后端才能检查更新' })
    else toast.error('检查更新失败', { description: message(error) })
  }
}

export function setRelayPreference(preference: RelayPreference): void {
  const previous = app.get().prefs.relay
  setPref('relay', preference)
  // 已经在房间里：立刻按新的连接方式重建链路，不用退房重进。
  if (session && previous !== preference) {
    toast('连接方式已切换', { description: '正在按新的方式重新建立链路' })
    void session.switchRelay(preference).catch((error) => toast.error('切换连接方式失败', { description: message(error) }))
  } else if (!session) {
    toast('中继偏好已保存', { description: '下次进入房间时生效' })
  }
}

/** 实测已配置的中继端点的延迟（HTTP /healthz）。 */
export async function measureRelays(): Promise<{ cf: number; self: number }> {
  // 第一次请求含 DNS、TCP 与 TLS 建连，偏慢；第二次复用连接，才是一来一回的延迟，取快的那个。
  const ping = async (id: EndpointId): Promise<number> => {
    if (!configured(id)) return 0
    const url = `${httpBase(endpoints[id])}/healthz`
    let best = -1
    for (let i = 0; i < 2; i++) {
      const started = performance.now()
      try {
        const response = await fetch(url, { cache: 'no-store' })
        if (!response.ok) return -1
        best = Math.max(best, Math.round(performance.now() - started))
      } catch {
        return -1
      }
    }
    return best
  }
  const [cf, self] = await Promise.all([ping('cf'), ping('self')])
  app.set({ relayLatency: { cf, self } })
  return { cf, self }
}

/** 供自动化与调试使用：当前会话对象（可能为空）。 */
export function currentSession(): MeshSession | null {
  return session
}
