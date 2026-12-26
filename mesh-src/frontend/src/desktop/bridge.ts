/**
 * 壳（Tauri）桥接。浏览器里所有方法都是空操作，界面按 `desktop.available` 与 `desktop.platform` 决定展示什么。
 * Tauri 的 API 全部动态引入：网页构建不会在启动时加载它们。
 *
 * 桌面壳与安卓壳是同一套 Rust 代码：端口映射在两端都可用；托盘、窗口控制、全局快捷键、开机自启、
 * 启动游戏与导出文件只在桌面可用。设备名、后台保活、通知、震动、扫码与运行时权限走安卓原生插件
 * `tessara-native`（Kotlin）。
 */
import type { Port } from '../data/types'

export interface TunnelFrame {
  streamId: number
  op: number
  data: Uint8Array
}

export interface PortStatus {
  id: string
  ok: boolean
  error: string
}

export interface DesktopBridge {
  readonly available: boolean
  /** 运行平台：浏览器 / 桌面壳 / 安卓壳。 */
  readonly platform: 'browser' | 'desktop' | 'android'
  /** 建立事件监听（隧道帧、窗口状态）。 */
  init(): Promise<void>
  deviceName(): Promise<string>
  setTray(enabled: boolean): Promise<void>
  hideToTray(): Promise<void>
  minimize(): Promise<void>
  toggleMaximize(): Promise<boolean>
  close(): Promise<void>
  setAutostart(enabled: boolean): Promise<void>
  isAutostartEnabled(): Promise<boolean>
  /** 弹出文件选择框，返回路径；取消时返回 null。 */
  pickFile(kind: 'exe' | 'image'): Promise<string | null>
  launch(path: string): Promise<void>
  /** 打开端口映射；role 决定本端隧道流的编号空间。桌面与安卓都可用。 */
  openPorts(ports: Port[], role: 'host' | 'guest'): Promise<PortStatus[]>
  closePorts(): Promise<void>
  /** 壳 → 页面：一个要经加密链路发给对端的隧道帧。 */
  onTunnelFrame: (frame: TunnelFrame) => void
  /** 页面 → 壳：对端发来的隧道帧。 */
  tunnelFrame(frame: TunnelFrame): void
  /** 全局快捷键：action 是动作名，pressed 区分按下与松开（按键说话需要）。 */
  onShortcut: (action: string, pressed: boolean) => void
  registerShortcuts(shortcuts: Record<string, string>): Promise<void>
  saveText(name: string, text: string): Promise<string | null>

  /* ── 安卓原生能力（桌面与浏览器里都是空操作） ─────────────────────────── */
  /** 启动前台服务：息屏后连接、语音与端口转发继续运行。 */
  startKeepAlive(title: string, text: string): Promise<void>
  /** 只更新常驻通知的文案。 */
  updateKeepAlive(title: string, text: string): Promise<void>
  stopKeepAlive(): Promise<void>
  /** 弹一条本地通知。 */
  notify(id: number, title: string, body: string): Promise<void>
  vibrate(ms: number): Promise<void>
  /** 调起相机扫码，返回扫到的文本（取消时为空串）。 */
  scanQr(): Promise<string>
  /** 申请运行时权限；返回「别名 → 状态」。别名：microphone / notifications / camera。 */
  requestPermissions(aliases?: string[]): Promise<Record<string, string>>
  /** 后台保活是否已加入电池白名单（不受电池优化限制）。 */
  isBatteryUnrestricted(): Promise<boolean>
  /** 打开系统的电池优化设置，让用户把 Tessara 加进白名单。 */
  openBatterySettings(): Promise<void>
  /** 取走待处理的深链（`tessara://join/房间码`）；没有就返回空串。 */
  deepLink(): Promise<string>

  /* ── 原生 UDP 通道（安卓 P2P） ────────────────────────────────────────── */
  /** 打开 UDP 套接字，返回本机端口（0 表示没有原生通道）。 */
  udpOpen(): Promise<number>
  /** 候选地址（本机 IPv4 + 回环 + STUN 映射地址）；要在 udpStart 之前调用。 */
  udpCandidates(stun: string[]): Promise<{ ip: string; port: number }[]>
  udpStart(): Promise<void>
  /** 把一个已密封的帧发给某个地址（打洞与正式发送都用它）。 */
  udpSend(data: Uint8Array, ip: string, port: number): Promise<void>
  udpClose(): Promise<void>
  /** 壳 → 页面：收到一个 UDP 数据报与它的来源地址。 */
  onUdpFrame: (frame: { data: Uint8Array; ip: string; port: number }) => void
}

interface TunnelPayload {
  streamId: number
  op: number
  data: number[]
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
/** 安卓壳：Tauri 移动端的 WebView（用户代理里带 Android）。 */
const isAndroid = isTauri && typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)
const isDesktop = isTauri && !isAndroid

const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
  const { invoke: call } = await import('@tauri-apps/api/core')
  return call<T>(command, args)
}

/** 安卓原生能力：命令注册在应用层（插件命令要过能力清单，应用命令不用）。 */
const nativeInvoke = invoke

class Bridge implements DesktopBridge {
  readonly available = isTauri
  readonly platform: 'browser' | 'desktop' | 'android' = !isTauri ? 'browser' : isAndroid ? 'android' : 'desktop'
  onTunnelFrame: (frame: TunnelFrame) => void = () => {}
  onShortcut: (action: string, pressed: boolean) => void = () => {}
  onUdpFrame: (frame: { data: Uint8Array; ip: string; port: number }) => void = () => {}

  async init(): Promise<void> {
    if (!isTauri) return
    const { listen } = await import('@tauri-apps/api/event')
    await listen<TunnelPayload>('tunnel-frame', (event) => {
      this.onTunnelFrame({
        streamId: event.payload.streamId,
        op: event.payload.op,
        data: Uint8Array.from(event.payload.data),
      })
    })
    await listen<{ data: number[]; ip: string; port: number }>('udp-frame', (event) => {
      this.onUdpFrame({ data: Uint8Array.from(event.payload.data), ip: event.payload.ip, port: event.payload.port })
    })
  }

  async deviceName(): Promise<string> {
    if (!isTauri) return ''
    if (isAndroid) return nativeInvoke<string>('native_device_name').catch(() => '安卓端')
    return invoke<string>('device_name')
  }

  async setTray(enabled: boolean): Promise<void> {
    if (!isDesktop) return
    await invoke('set_tray_enabled', { enabled })
  }

  async hideToTray(): Promise<void> {
    if (!isDesktop) return
    await invoke('window_hide_to_tray')
  }

  async minimize(): Promise<void> {
    if (!isDesktop) return
    await invoke('window_minimize')
  }

  async toggleMaximize(): Promise<boolean> {
    if (!isDesktop) return false
    return invoke<boolean>('window_toggle_maximize')
  }

  async close(): Promise<void> {
    if (!isDesktop) return
    await invoke('window_close')
  }

  async setAutostart(enabled: boolean): Promise<void> {
    if (!isDesktop) return
    const autostart = await import('@tauri-apps/plugin-autostart')
    if (enabled) await autostart.enable()
    else await autostart.disable()
  }

  async isAutostartEnabled(): Promise<boolean> {
    if (!isDesktop) return false
    const autostart = await import('@tauri-apps/plugin-autostart')
    return autostart.isEnabled()
  }

  async pickFile(kind: 'exe' | 'image'): Promise<string | null> {
    if (!isDesktop) return null
    const { open } = await import('@tauri-apps/plugin-dialog')
    const filters =
      kind === 'exe'
        ? [{ name: '可执行文件', extensions: ['exe', 'bat', 'cmd', 'lnk'] }]
        : [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }]
    const picked = await open({ multiple: false, directory: false, filters })
    return typeof picked === 'string' ? picked : null
  }

  async launch(path: string): Promise<void> {
    if (!isDesktop) throw new Error('只有桌面端可以启动游戏')
    await invoke('launch_game', { path })
  }

  async openPorts(ports: Port[], role: 'host' | 'guest'): Promise<PortStatus[]> {
    if (!isTauri) return []
    return invoke<PortStatus[]>('ports_open', {
      role,
      ports: ports.map((port) => ({ id: port.id, local: port.local, proto: port.proto, target: port.target })),
    })
  }

  async closePorts(): Promise<void> {
    if (!isTauri) return
    await invoke('ports_close')
  }

  tunnelFrame(frame: TunnelFrame): void {
    if (!isTauri) return
    void invoke('tunnel_frame', { streamId: frame.streamId, op: frame.op, data: Array.from(frame.data) }).catch(() => undefined)
  }

  async registerShortcuts(shortcuts: Record<string, string>): Promise<void> {
    if (!isDesktop) return
    const globalShortcut = await import('@tauri-apps/plugin-global-shortcut')
    await globalShortcut.unregisterAll()
    for (const [action, accelerator] of Object.entries(shortcuts)) {
      // 单键（按键说话）不注册成全局热键，否则会在所有程序里吞掉这个键；它只在窗口获得焦点时生效。
      if (!accelerator || !accelerator.includes('+')) continue
      try {
        await globalShortcut.register(accelerator, (event) => this.onShortcut(action, event.state === 'Pressed'))
      } catch {
        // 组合键被别的程序占用时跳过，界面会提示冲突
      }
    }
  }

  async saveText(name: string, text: string): Promise<string | null> {
    if (!isDesktop) return null
    const { save } = await import('@tauri-apps/plugin-dialog')
    const path = await save({ defaultPath: name })
    if (!path) return null
    await invoke('write_text_file', { path, text })
    return path
  }

  /* ── 安卓原生能力 ─────────────────────────────────────────────────────── */

  async startKeepAlive(title: string, text: string): Promise<void> {
    if (!isAndroid) return
    await nativeInvoke('native_start_keep_alive', { title, text })
  }

  async updateKeepAlive(title: string, text: string): Promise<void> {
    if (!isAndroid) return
    await nativeInvoke('native_update_keep_alive', { title, text })
  }

  async stopKeepAlive(): Promise<void> {
    if (!isAndroid) return
    await nativeInvoke('native_stop_keep_alive')
  }

  async notify(id: number, title: string, body: string): Promise<void> {
    if (!isAndroid) return
    await nativeInvoke('native_notify', { id, title, body })
  }

  async vibrate(ms: number): Promise<void> {
    if (!isAndroid) return
    await nativeInvoke('native_vibrate', { ms })
  }

  async scanQr(): Promise<string> {
    if (!isAndroid) return ''
    return nativeInvoke<string>('native_scan_qr')
  }

  async requestPermissions(aliases: string[] = []): Promise<Record<string, string>> {
    if (!isAndroid) return {}
    return nativeInvoke<Record<string, string>>('native_request_permissions', { permissions: aliases })
  }

  async isBatteryUnrestricted(): Promise<boolean> {
    if (!isAndroid) return true
    return nativeInvoke<boolean>('native_battery_unrestricted').catch(() => false)
  }

  async openBatterySettings(): Promise<void> {
    if (!isAndroid) return
    await nativeInvoke('native_open_battery_settings')
  }

  async deepLink(): Promise<string> {
    if (!isAndroid) return ''
    return nativeInvoke<string>('native_deep_link').catch(() => '')
  }

  /* ── 原生 UDP 通道 ────────────────────────────────────────────────────── */

  async udpOpen(): Promise<number> {
    if (!isAndroid) return 0
    return invoke<number>('udp_open')
  }

  async udpCandidates(stun: string[]): Promise<{ ip: string; port: number }[]> {
    if (!isAndroid) return []
    return invoke<{ ip: string; port: number }[]>('udp_candidates', { stun })
  }

  async udpStart(): Promise<void> {
    if (!isAndroid) return
    await invoke('udp_start')
  }

  async udpSend(data: Uint8Array, ip: string, port: number): Promise<void> {
    if (!isAndroid) return
    await invoke('udp_send', { data: Array.from(data), ip, port })
  }

  async udpClose(): Promise<void> {
    if (!isAndroid) return
    await invoke('udp_close')
  }
}

export const desktop: DesktopBridge = new Bridge()
