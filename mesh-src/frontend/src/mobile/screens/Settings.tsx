import {
  ArrowRight01Icon,
  Copy01Icon,
  Delete02Icon,
  Download01Icon,
  Image01Icon,
  InformationCircleIcon,
  Moon02Icon,
  PaletteIcon,
  RefreshIcon,
  Shield01Icon,
  Sun01Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useRef, useState } from 'react'

import { linkLabel } from '@/app/labels'
import { GlassActionButton, GlassButton, GlassTabs } from '@/components/liquid-glass'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { toast } from '@/components/liquid-glass/glass-toast'
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider'
import { Switch } from '@/components/liquid-glass/controls/Switch'

import {
  checkUpdate,
  clearBackgroundImage,
  clearCache,
  copyText,
  exportDiagnostics,
  measureRelays,
  navigate,
  runDiagnostics,
  setBackgroundImage,
  setPref,
  setProfileName,
  setRelayPreference,
  setShortcut,
  updateProfile,
} from '@/core/actions'
import { APP_VERSION } from '@/core/config'
import { configured, type EndpointId } from '@/core/endpoints'
import { AVATAR_COLORS, NAME_MAX, NAME_MIN, compressImage, initialOf, validateName, type Profile } from '@/core/profile'
import type { RelayPreference } from '@/core/signaling'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { prettyCode } from '@/data/catalog'
import { desktop } from '@/desktop/bridge'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/device'

import { ServerSheet } from '../app/ServerSetup'
import { ConfirmSheet, Sheet } from '../app/Sheet'
import { Avatar, Card, Chip, Divider, Eyebrow, KeyCap, ListRow, Section, Stat, StatGrid, StatusDot } from '../app/ui'

const ENDPOINT_IDS: EndpointId[] = ['self', 'cf']
const ENDPOINT_NAME: Record<EndpointId, string> = { self: '自建', cf: 'Cloudflare' }
const RELAY_LABEL: Record<RelayPreference, string> = {
  auto: '自动（自建优先）',
  cf: '只用 Cloudflare',
  self: '只用自建',
}

const HELP: { label: string; detail: string }[] = [
  { label: '怎么联机', detail: '房主创建房间并把房间码发给你；在大厅输入房间码即可' },
  { label: '语音没有声音', detail: '检查浏览器是否允许麦克风；浏览器要求先有一次点击才能出声' },
  { label: '游戏怎么连', detail: '在隧道页添加端口映射，把本机端口转发到对端的回环地址' },
]

const SHORTCUT_ROWS: { action: string; label: string }[] = [
  { action: 'ptt', label: '按键说话' },
  { action: 'mute', label: '静音麦克风' },
  { action: 'deafen', label: '关闭扬声器' },
  { action: 'voice', label: '打开 / 关闭语音面板' },
  { action: 'invite', label: '复制房间码' },
  { action: 'window', label: '显示 / 隐藏主窗口' },
]

/** 中继最近一次测速的文案（0 表示还没测过，-1 表示不可达）。 */
const latencyText = (value: number): string => (value > 0 ? `${value} ms` : value < 0 ? '不可达' : '尚未测速')

/** 网络自检的一行：一个状态点、一句话。 */
function CheckRow({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <ListRow
      dense
      leading={<StatusDot tone={ok ? 'good' : 'warn'} />}
      title={label}
      detail={detail}
      trailing={<Chip tone={ok ? 'good' : 'quiet'}>{ok ? '正常' : '注意'}</Chip>}
    />
  )
}

/** 快捷键：浏览器里只在窗口内生效，键位本身要桌面端才能改。 */
function ShortcutsSection({ shortcuts, editable }: { shortcuts: Record<string, string>; editable: boolean }) {
  const [listening, setListening] = useState<string | null>(null)

  useEffect(() => {
    if (!listening) return
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      const parts: string[] = []
      if (event.ctrlKey || event.metaKey) parts.push('Ctrl')
      if (event.altKey) parts.push('Alt')
      if (event.shiftKey) parts.push('Shift')
      const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key
      const action = listening
      setListening(null)
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return
      parts.push(key)
      setShortcut(action, parts.join('+'))
    }
    window.addEventListener('keydown', onKey, { once: true })
    return () => window.removeEventListener('keydown', onKey)
  }, [listening])

  return (
    <Card className="px-4 py-1">
      {SHORTCUT_ROWS.map((row, index) => {
        const keys = (shortcuts[row.action] ?? '').split('+').filter(Boolean)
        return (
          <div key={row.action}>
            {index > 0 ? <Divider /> : null}
            <div className="flex items-center justify-between gap-3 py-2.5">
              <span className="text-[12px] text-[var(--text-soft)]">{row.label}</span>
              <span className="flex items-center gap-1.5">
                {keys.length === 0 ? <span className="text-[10.5px] text-[var(--text-faint)]">未设置</span> : null}
                {keys.map((key, position) => (
                  <span key={`${key}-${position}`} className="flex items-center gap-1.5">
                    {position > 0 ? <span className="text-[9px] text-[var(--text-faint)]">+</span> : null}
                    <KeyCap>{key}</KeyCap>
                  </span>
                ))}
                <GlassButton size="sm" className="ml-2" disabled={!editable} onClick={() => setListening(row.action)}>
                  {listening === row.action ? '按下…' : '修改'}
                </GlassButton>
              </span>
            </div>
          </div>
        )
      })}
    </Card>
  )
}

export function Settings() {
  const profile = useStore(app, (state) => state.profile)
  const prefs = useStore(app, (state) => state.prefs)
  const backend = useStore(app, (state) => state.backend)
  const relayLatency = useStore(app, (state) => state.relayLatency)
  const desktopAvailable = useStore(app, (state) => state.desktop.available)
  const desktopOnly = useStore(app, (state) => state.desktop.platform === 'desktop')
  const isAndroid = useStore(app, (state) => state.desktop.platform === 'android')
  const server = useStore(app, (state) => state.server)
  const stats = useStore(app, (state) => state.stats)
  const socialError = useStore(app, (state) => state.socialError)
  const inRoom = useStore(app, (state) => state.session !== null)
  const link = useStore(app, (state) => {
    const session = state.session
    if (!session) return { ok: false, detail: '不在房间中' }
    if (session.link.phase !== 'ready') return { ok: false, detail: session.linkError || '尚未建立' }
    return { ok: true, detail: `${linkLabel(session.link)} · RTT ${session.rtt} ms` }
  })

  const [profileOpen, setProfileOpen] = useState(false)
  const [relayOpen, setRelayOpen] = useState(false)
  const [serverOpen, setServerOpen] = useState(false)
  const [batteryFree, setBatteryFree] = useState(true)
  // 安卓：后台保活要靠电池白名单；从系统设置回来时刷新一下状态。
  useEffect(() => {
    if (!isAndroid) return
    const refresh = () => void desktop.isBatteryUnrestricted().then(setBatteryFree)
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [isAndroid])
  const [clearOpen, setClearOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [draftName, setDraftName] = useState(profile.name)
  const [draftColor, setDraftColor] = useState(profile.color)
  const [draftDevice, setDraftDevice] = useState(profile.device)
  const avatarInput = useRef<HTMLInputElement>(null)
  const backgroundInput = useRef<HTMLInputElement>(null)

  const openProfile = () => {
    haptic('light')
    setDraftName(profile.name)
    setDraftColor(profile.color)
    setDraftDevice(profile.device)
    setProfileOpen(true)
  }

  const saveProfile = () => {
    const error = validateName(draftName)
    if (error) {
      toast.error('昵称没保存', { description: error })
      return
    }
    const nameChanged = draftName.trim() !== profile.name
    const device = draftDevice.trim().slice(0, 40)
    const patch: Partial<Profile> = {}
    if (draftColor !== profile.color) patch.color = draftColor
    if (device && device !== profile.device) patch.device = device
    const changed = Object.keys(patch).length > 0
    if (nameChanged) setProfileName(draftName)
    if (changed) void updateProfile(patch)
    setProfileOpen(false)
    haptic('success')
    if (!nameChanged) toast.success(changed ? '资料已保存' : '资料没有改动')
  }

  const uploadAvatar = async (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast.error('不是图片文件', { description: '支持 PNG / JPG / WebP / GIF' })
      return
    }
    try {
      // 头像要随心跳登记到注册表（大厅与好友列表也要显示），所以压得比本地显示所需的还小一些。
      const avatar = await compressImage(file, 160, 0.82)
      await updateProfile({ avatar })
      toast.success('头像已更新', { description: '房间里的对端会看到新头像' })
    } catch (error) {
      toast.error('头像处理失败', { description: error instanceof Error ? error.message : String(error) })
    }
  }

  const recheck = async () => {
    setChecking(true)
    const result = await measureRelays()
    setChecking(false)
    toast.success('网络自检完成', { description: `Cloudflare ${latencyText(result.cf)} · 自建 ${latencyText(result.self)}` })
  }

  /** 诊断结果按步骤写进时间轴（隧道页），所以开跑后切过去看。 */
  const diagnose = () => {
    haptic('light')
    if (!inRoom) {
      void runDiagnostics()
      return
    }
    navigate('tunnel')
    void runDiagnostics()
  }

  const relayDetail =
    prefs.relay === 'auto' ? RELAY_LABEL.auto : `${RELAY_LABEL[prefs.relay]} · ${latencyText(relayLatency[prefs.relay as EndpointId])}`

  return (
    <div className="page px-4 md:px-6">
      <div className="flex flex-col gap-5 pt-1 pb-[var(--page-bottom)] md:grid md:grid-cols-2 md:items-start md:gap-5">
        {/* ── 个人资料 ──────────────────────────────────────────────── */}
        <Card className="p-4 md:col-span-2">
          <div className="flex items-center gap-3">
            <button type="button" onClick={openProfile} className="tap relative" aria-label="修改头像与昵称">
              <Avatar initial={initialOf(profile.name)} color={profile.color} avatar={profile.avatar} size="xl" ring />
              <span className="absolute -right-1 -bottom-1 grid size-6 place-items-center rounded-full bg-[var(--background)] text-[var(--text-soft)] ring-1 ring-[var(--panel-border)]">
                <HugeiconsIcon icon={UserIcon} className="size-3" />
              </span>
            </button>

            <div className="min-w-0 flex-1">
              <p className="truncate text-[17px] font-semibold tracking-tight">{profile.name}</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-faint)]">{profile.device}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <Chip tone="good">本机身份</Chip>
                <Chip tone={backend.reachable ? 'brand' : 'bad'}>{backend.reachable ? `后端 ${backend.latency} ms` : '后端不可达'}</Chip>
                <button type="button" className="tap" aria-label="复制好友码" onClick={() => void copyText(profile.id, '好友码')}>
                  <Chip>好友码 {prettyCode(profile.id)}</Chip>
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={openProfile}
              className="tap flex h-9 shrink-0 items-center gap-1 rounded-full border border-[var(--panel-border)] px-3 text-[11.5px] font-medium text-[var(--text-soft)]"
            >
              编辑
              <HugeiconsIcon icon={ArrowRight01Icon} className="size-3" />
            </button>
          </div>
        </Card>

        {/* ── 默认房间设置 ──────────────────────────────────────────── */}
        <Section title="默认房间设置" meta="新建房间时套用" className="md:col-span-1">
          <Card className="px-4 py-1">
            <div className="py-3">
              <Switch size="md" label="创建时开启语音" description="进入房间自动加入语音频道" checked={prefs.defaultVoice} onChange={(next) => setPref('defaultVoice', next)} />
            </div>
            <Divider />
            <div className="py-3">
              <Switch size="md" label="默认仅好友可加入" description="新建的房间默认上锁" checked={prefs.defaultFriendsOnly} onChange={(next) => setPref('defaultFriendsOnly', next)} />
            </div>
            <Divider />
            <div className="py-3">
              <Switch size="md" label="自动接受好友邀请" description="收到邀请后直接进入房间" checked={prefs.autoAcceptInvites} onChange={(next) => setPref('autoAcceptInvites', next)} />
            </div>
            <Divider />
            <div className="py-3">
              <Switch size="md" label="创建后自动复制房间码" description="方便直接发给朋友" checked={prefs.copyCodeOnCreate} onChange={(next) => setPref('copyCodeOnCreate', next)} />
            </div>
          </Card>
        </Section>

        {/* ── 网络与隧道 ────────────────────────────────────────────── */}
        <Section title="网络与隧道" className="md:col-span-1">
          <Card className="px-1 py-1">
            {desktopAvailable ? (
              <>
                <ListRow dense title="服务器" detail={server || '未设置'} chevron onClick={() => setServerOpen(true)} />
                <Divider className="ml-3" />
              </>
            ) : null}
            {isAndroid ? (
              <>
                <ListRow
                  dense
                  title="后台保活"
                  detail={batteryFree ? '已加入电池白名单：息屏后连接、语音与端口转发保持运行' : '点此把 Tessara 加入电池白名单，否则息屏后会被系统杀掉'}
                  chevron
                  onClick={() => void desktop.openBatterySettings()}
                />
                <Divider className="ml-3" />
              </>
            ) : null}
            <ListRow dense title="默认中继" detail={relayDetail} chevron onClick={() => setRelayOpen(true)} />
            <Divider className="ml-3" />
            <ListRow
              dense
              title="重新测速"
              detail="实测两个中继端点的延迟"
              trailing={<HugeiconsIcon icon={RefreshIcon} className={cn('size-4 text-[var(--text-faint)]', checking && 'animate-spin')} />}
              onClick={() => void recheck()}
            />
            <Divider className="ml-3" />
            <ListRow
              dense
              title="端口映射"
              detail={
                desktopAvailable
                  ? `${prefs.ports.length} 条映射 · 在隧道页管理`
                  : '在隧道页管理 · 浏览器端不能监听本机端口'
              }
              trailing={<HugeiconsIcon icon={Shield01Icon} className="size-4 text-[var(--text-faint)]" />}
              chevron
              onClick={() => navigate('tunnel')}
            />
          </Card>

          <Card className="px-4 py-1">
            <div className="py-3">
              <Switch
                size="md"
                label="开机自动启动"
                description={desktopOnly ? '登录后在托盘后台运行' : '只有桌面端支持'}
                checked={prefs.autostart}
                disabled={!desktopOnly}
                onChange={(next) => setPref('autostart', next)}
              />
            </div>
            <Divider />
            <div className="py-3">
              <Switch
                size="md"
                label="最小化 / 关闭窗口时隐藏到托盘"
                description={desktopOnly ? '不中断正在进行的房间' : '只有桌面端支持'}
                checked={prefs.tray}
                disabled={!desktopOnly}
                onChange={(next) => setPref('tray', next)}
              />
            </div>
          </Card>
          {!desktopOnly ? (
            <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              {desktopAvailable ? '安卓端没有托盘与开机自启；用桌面端打开后可用。' : '在浏览器里打开时没有托盘与开机自启；用桌面端打开后可用。'}
            </p>
          ) : null}
        </Section>

        {/* ── 网络自检 ──────────────────────────────────────────────── */}
        <Section title="网络自检" meta={backend.reachable ? `后端 ${backend.latency} ms` : '后端不可达'} className="md:col-span-1">
          <Card className="px-1 py-1">
            <CheckRow ok={backend.reachable} label="后端" detail={backend.error || `配置与房间列表 · ${backend.latency} ms`} />
            {ENDPOINT_IDS.filter(configured).map((id) => (
              <div key={id}>
                <Divider className="ml-3" />
                <CheckRow ok={relayLatency[id] > 0} label={`${ENDPOINT_NAME[id]}中继`} detail={latencyText(relayLatency[id])} />
              </div>
            ))}
            <Divider className="ml-3" />
            <CheckRow
              ok={Boolean(backend.config && backend.config.stun.length > 0)}
              label="STUN（打洞用）"
              detail={backend.config ? backend.config.stun.map((server) => server.urls).join('、') : '读取配置失败'}
            />
            <Divider className="ml-3" />
            <CheckRow
              ok={Boolean(backend.config && backend.config.turn.length > 0)}
              label="TURN"
              detail={
                backend.config
                  ? backend.config.turn.length > 0
                    ? `${backend.config.turn.length} 个已配置`
                    : '未配置：打洞失败后直接落到中继'
                  : '读取配置失败'
              }
            />
            <Divider className="ml-3" />
            <CheckRow ok={link.ok} label="当前链路" detail={link.detail} />
          </Card>

          <Card className="p-4">
            <Eyebrow>大厅与好友</Eyebrow>
            <div className="mt-2.5">
              <StatGrid cols={3}>
                <Stat label="在线" value={stats.online} unit="人" />
                <Stat label="房间" value={stats.rooms} unit="个" />
                <Stat label="平均延迟" value={stats.avgPing > 0 ? stats.avgPing : '—'} unit={stats.avgPing > 0 ? 'ms' : undefined} />
              </StatGrid>
            </div>
            {socialError ? <p className="mt-2.5 text-[10.5px] leading-relaxed text-[var(--text-faint)]">{socialError}</p> : null}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <GlassButton size="md" icon={<HugeiconsIcon icon={RefreshIcon} />} onClick={() => void recheck()} disabled={checking}>
                {checking ? '检测中' : '重新检测'}
              </GlassButton>
              <GlassButton size="md" icon={<HugeiconsIcon icon={Shield01Icon} />} onClick={diagnose}>
                {inRoom ? '链路诊断' : '链路诊断（需在房间内）'}
              </GlassButton>
            </div>
          </Card>
        </Section>

        {/* ── 外观 ──────────────────────────────────────────────────── */}
        <Section title="外观" className="md:col-span-1">
          <Card className="p-4">
            <div className="flex items-center justify-between">
              <Eyebrow>主题</Eyebrow>
              <HugeiconsIcon icon={PaletteIcon} className="size-4 text-[var(--text-faint)]" />
            </div>
            <div className="mt-2">
              <GlassTabs
                aria-label="主题"
                size="lg"
                className="w-full"
                value={prefs.theme}
                onValueChange={(next) => {
                  haptic('light')
                  setPref('theme', next)
                }}
                options={[
                  { value: 'dark', label: '深色', icon: <HugeiconsIcon icon={Moon02Icon} /> },
                  { value: 'light', label: '浅色', icon: <HugeiconsIcon icon={Sun01Icon} /> },
                ]}
              />
            </div>
            <p className="mt-2 text-[10.5px] text-[var(--text-faint)]">玻璃材质会自动适配背景亮度</p>

            <Divider className="my-3.5" />

            <Eyebrow>玻璃染色</Eyebrow>
            <div className="mt-2">
              <GlassTabs
                aria-label="玻璃染色"
                size="md"
                className="w-full"
                value={prefs.tint}
                onValueChange={(next) => {
                  haptic('light')
                  setPref('tint', next)
                }}
                options={[
                  { value: 'auto', label: '跟随主题' },
                  { value: 'cool', label: '冷白' },
                  { value: 'warm', label: '暖白' },
                ]}
              />
            </div>
            <p className="mt-2 text-[10.5px] text-[var(--text-faint)]">只改变玻璃的色调，不改组件本身</p>

            <Divider className="my-3.5" />

            <Switch
              size="md"
              label="减少动态效果"
              description="极光、页面切换与光点不再动画"
              checked={prefs.reduceMotion}
              onChange={(next) => setPref('reduceMotion', next)}
            />

            <Divider className="my-3.5" />

            <Eyebrow>自定义背景</Eyebrow>
            <input
              ref={backgroundInput}
              type="file"
              accept="image/*"
              className="hidden"
              aria-label="选择背景图片"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void setBackgroundImage(file)
              }}
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <GlassButton size="md" icon={<HugeiconsIcon icon={Image01Icon} />} onClick={() => backgroundInput.current?.click()}>
                {prefs.backgroundImage ? '更换图片' : '选择图片'}
              </GlassButton>
              {prefs.backgroundImage ? (
                <GlassButton size="md" onClick={() => void clearBackgroundImage()}>
                  恢复极光
                </GlassButton>
              ) : null}
            </div>
            <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--text-faint)]">图片会压到最长边 2560 像素并存在本机，不上传</p>
            {prefs.backgroundImage ? (
              <div className="mt-3">
                <RangeSlider
                  label="遮罩浓度"
                  size="sm"
                  value={prefs.backgroundDim}
                  min={0}
                  max={80}
                  onChange={(next) => setPref('backgroundDim', next)}
                  startIcon="none"
                  endIcon="none"
                />
                <p className="mt-1 text-[10.5px] text-[var(--text-faint)]">在图片上盖一层底色，保证文字可读</p>
              </div>
            ) : null}
          </Card>
        </Section>

        {/* ── 通知 ──────────────────────────────────────────────────── */}
        <Section title="通知" className="md:col-span-1">
          <Card className="px-4 py-1">
            <div className="py-3">
              <Switch
                size="md"
                label="房间动态通知"
                description="邀请、对端进出与网络波动"
                checked={prefs.notifications}
                onChange={(next) => setPref('notifications', next)}
              />
            </div>
            <Divider />
            <div className="py-3">
              <Switch size="md" label="显示延迟数值" description="在房间列表显示毫秒数" checked={prefs.showPing} onChange={(next) => setPref('showPing', next)} />
            </div>
          </Card>
        </Section>

        {/* ── 快捷键 ────────────────────────────────────────────────── */}
        <Section title="快捷键" meta={desktopOnly ? undefined : '仅桌面端'} className="md:col-span-1">
          <ShortcutsSection shortcuts={prefs.shortcuts} editable={desktopOnly} />
          <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            在输入框里打字时快捷键不触发。桌面端会把带修饰键的组合键注册为全局快捷键；按键说话是单键，只在窗口内生效。
          </p>
        </Section>

        {/* ── 帮助 ──────────────────────────────────────────────────── */}
        <Section title="帮助" className="md:col-span-1">
          <Card className="px-4 py-1">
            {HELP.map((item, index) => (
              <div key={item.label}>
                {index > 0 ? <Divider /> : null}
                <div className="py-2.5">
                  <p className="text-[12px] font-medium">{item.label}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-faint)]">{item.detail}</p>
                </div>
              </div>
            ))}
          </Card>
        </Section>

        {/* ── 关于 ──────────────────────────────────────────────────── */}
        <Section title="关于" className="md:col-span-1">
          <Card>
            <div className="p-4">
              <div className="flex items-center gap-3">
                <div className="min-w-0">
                  <p className="text-[19px] leading-none font-semibold tracking-tight">Tessara</p>
                  <p className="mt-1 text-[11.5px] text-[var(--text-soft)]">把朋友的电脑拉进同一个局域网。</p>
                </div>
                <Chip tone="brand" className="ml-auto">
                  {desktopOnly ? '桌面端' : desktopAvailable ? '安卓' : '浏览器'}
                </Chip>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <GlassActionButton
                  size="lg"
                  pendingLabel="正在检查"
                  successLabel="已检查"
                  resetAfter={3600}
                  onAction={async () => {
                    await checkUpdate()
                  }}
                >
                  检查更新
                </GlassActionButton>
                <GlassButton
                  size="lg"
                  icon={<HugeiconsIcon icon={InformationCircleIcon} />}
                  onClick={() =>
                    toast('更新日志', {
                      description: '0.9.4：房间聊天、在线房间与好友、端口映射、自定义背景、托盘常驻；引擎与浏览器之间新增链路 RTT 与聊天回执',
                    })
                  }
                >
                  更新日志
                </GlassButton>
              </div>

              <div className="mt-4 border-t border-[var(--hairline)] pt-3">
                <StatGrid cols={2}>
                  <Stat label="版本" value={APP_VERSION} mono />
                  <Stat label="协议" value={backend.version?.protocol ?? 'mesh-v1'} mono />
                  <Stat label="房间上限" value={`${backend.version?.maxPeers ?? 2} 台`} mono />
                  <Stat label="后端版本" value={backend.version?.version ?? '—'} mono />
                </StatGrid>
              </div>
            </div>
          </Card>

          <div className="flex items-start gap-2 rounded-[18px] border border-[var(--hairline)] px-3 py-2.5">
            <HugeiconsIcon icon={InformationCircleIcon} className="mt-0.5 size-4 shrink-0 text-[var(--text-faint)]" />
            <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              两台设备在同一局域网时会自动建立直连（WebRTC），语音、聊天与端口转发不经过中继；否则走中继。两台桌面端之间会先尝试 UDP P2P。
              {desktopAvailable ? '启动游戏需要桌面端。' : '浏览器端不能监听本机端口：端口映射与启动游戏需要桌面端。'}
            </p>
          </div>

          <Card className="px-1 py-1">
            <ListRow
              dense
              title="导出诊断包"
              detail="状态与最近 500 行日志，不含任何密钥"
              trailing={<HugeiconsIcon icon={Download01Icon} className="size-4 text-[var(--text-faint)]" />}
              onClick={() => void exportDiagnostics()}
            />
            <Divider className="ml-3" />
            <ListRow
              dense
              title="清除本地缓存"
              detail="房间历史、日志、诊断时间轴与自定义背景"
              trailing={<HugeiconsIcon icon={Delete02Icon} className="size-4 text-rose-400" />}
              onClick={() => setClearOpen(true)}
            />
            <Divider className="ml-3" />
            <ListRow
              dense
              title="许可与第三方组件"
              detail="Liquid Glass UI (MIT) · UI SDK · Hugeicons · RNNoise (BSD) · Opus (WebCodecs)"
              chevron
              onClick={() =>
                toast('许可与第三方组件', {
                  description: 'Liquid Glass UI (MIT) · UI SDK · Hugeicons · RNNoise (BSD) · Opus (WebCodecs)',
                })
              }
            />
          </Card>

          <div className="flex items-center justify-center gap-2 pb-2 text-[10px] text-[var(--text-faint)]">© 2026 Tessara</div>
        </Section>
      </div>

      {/* ── 个人资料面板 ─────────────────────────────────────────────── */}
      <Sheet
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        title="个人资料"
        description="房间与好友列表里显示的名字"
        footer={
          <GlassButton size="lg" material="tinted" className="w-full bg-[#5b6cff] text-white" onClick={saveProfile}>
            保存
          </GlassButton>
        }
      >
        <div className="flex flex-col gap-4 pb-2">
          <div className="flex flex-col items-center gap-2 py-2">
            <Avatar initial={initialOf(draftName || profile.name)} color={draftColor} avatar={profile.avatar} size="xl" ring />
            <input
              ref={avatarInput}
              type="file"
              accept="image/*"
              className="hidden"
              aria-label="选择头像图片"
              onChange={(event) => {
                void uploadAvatar(event.target.files?.[0])
                event.target.value = ''
              }}
            />
            <div className="flex items-center gap-1.5">
              <GlassButton size="sm" icon={<HugeiconsIcon icon={Image01Icon} />} onClick={() => avatarInput.current?.click()}>
                上传
              </GlassButton>
              {profile.avatar ? (
                <GlassButton
                  size="sm"
                  onClick={() => {
                    void updateProfile({ avatar: null })
                    toast('已恢复首字头像')
                  }}
                >
                  移除
                </GlassButton>
              ) : null}
            </div>
            <span className="text-[10.5px] text-[var(--text-faint)]">没有上传头像时，用昵称首字加下面的颜色</span>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="px-1 text-[12px] font-medium text-[var(--text-soft)]">昵称</span>
            <GlassInput
              size="lg"
              className="w-full"
              value={draftName}
              onValueChange={(next) => setDraftName(next.slice(0, NAME_MAX))}
              start={<HugeiconsIcon icon={UserIcon} />}
              aria-label="昵称"
              maxLength={NAME_MAX}
            />
            <span className="px-1 text-[10.5px] text-[var(--text-faint)]">
              {NAME_MIN}–{NAME_MAX} 个字符，房间内与好友列表都会显示
            </span>
          </label>

          <div className="flex flex-col gap-2">
            <span className="px-1 text-[12px] font-medium text-[var(--text-soft)]">头像颜色</span>
            <div className="flex items-center gap-2.5 px-1">
              {AVATAR_COLORS.map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-label={`选择颜色 ${item}`}
                  onClick={() => {
                    haptic('light')
                    setDraftColor(item)
                  }}
                  className="tap grid size-9 place-items-center rounded-full"
                  style={{
                    background: `linear-gradient(150deg, ${item}, color-mix(in srgb, ${item} 50%, #05060a))`,
                    boxShadow: draftColor === item ? `0 0 0 2px var(--background), 0 0 0 3.5px ${item}` : 'none',
                  }}
                >
                  {draftColor === item ? <span className="size-1.5 rounded-full bg-white" /> : null}
                </button>
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="px-1 text-[12px] font-medium text-[var(--text-soft)]">本机设备名</span>
            <GlassInput
              size="lg"
              className="w-full"
              value={draftDevice}
              onValueChange={(next) => setDraftDevice(next.slice(0, 40))}
              aria-label="设备名"
              maxLength={40}
            />
          </label>

          <div className="rounded-2xl bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] px-3 py-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11.5px] text-[var(--text-faint)]">我的好友码</span>
              <button
                type="button"
                aria-label="复制好友码"
                className="tap flex items-center gap-1.5 font-mono text-[11.5px] tracking-[0.16em] text-[var(--text-soft)]"
                onClick={() => void copyText(profile.id, '好友码')}
              >
                {prettyCode(profile.id)}
                <HugeiconsIcon icon={Copy01Icon} className="size-3.5" />
              </button>
            </div>
          </div>

          <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            不需要登录：昵称、头像与设备名只保存在这台设备上。加入房间后，昵称、头像、头像色和设备名会告诉同房间的对端，并显示在大厅的房间列表与好友列表里。
          </p>
        </div>
      </Sheet>

      {/* ── 服务器地址（安卓壳） ─────────────────────────────────────── */}
      <ServerSheet open={serverOpen} onClose={() => setServerOpen(false)} />

      {/* ── 默认中继面板 ─────────────────────────────────────────────── */}
      <Sheet open={relayOpen} onClose={() => setRelayOpen(false)} title="默认中继" description="在房间里切换会立即重连">
        <div className="flex flex-col gap-1 pb-1">
          {(['auto', 'self', 'cf'] as RelayPreference[])
            .filter((value) => value === 'auto' || value === 'self' || configured(value))
            .map((value) => {
              const latency = value === 'auto' ? 0 : relayLatency[value as EndpointId]
              return (
                <ListRow
                  key={value}
                  title={RELAY_LABEL[value]}
                  detail={value === 'auto' ? '先试自建，不行再走 Cloudflare' : `只用${ENDPOINT_NAME[value as EndpointId]}中继`}
                  trailing={value === 'auto' ? undefined : <span className="font-mono text-[11.5px] text-[var(--text-soft)]">{latencyText(latency)}</span>}
                  onClick={() => {
                    haptic('light')
                    // 与隧道页同一个动作：已经在房间里就立刻按新的方式重连。
                    setRelayPreference(value)
                    setRelayOpen(false)
                  }}
                  className={value === prefs.relay ? 'bg-[color-mix(in_srgb,var(--brand)_10%,transparent)]' : undefined}
                />
              )
            })}
        </div>
      </Sheet>

      <ConfirmSheet
        open={clearOpen}
        onClose={() => setClearOpen(false)}
        title="清除本地缓存？"
        description="会退出房间，并删除房间历史、日志、诊断时间轴与自定义背景。昵称、头像、好友与端口映射保留。"
        confirmLabel="清除缓存"
        destructive
        onConfirm={() => void clearCache()}
      />
    </div>
  )
}
