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

import { GlassActionButton, GlassButton, GlassButtonGroup, GlassButtonGroupItem, GlassTabs } from '@/components/liquid-glass'
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
  GlassDialogTrigger,
} from '@/components/liquid-glass/glass-dialog'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { GlassSelect } from '@/components/liquid-glass/glass-select'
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
  setBackgroundImage,
  setPref,
  setProfileName,
  setRelayPreference,
  setShortcut,
  updateProfile,
} from '@/core/actions'
import { APP_VERSION } from '@/core/config'
import { configured, type EndpointId } from '@/core/endpoints'
import { AVATAR_COLORS, compressImage, initialOf, validateName } from '@/core/profile'
import type { RelayPreference } from '@/core/signaling'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { useInputValue } from '@/core/useInputValue'
import { prettyCode } from '@/data/catalog'
import { linkLabel } from '../app/labels'
import { Avatar, Chip, Divider, Eyebrow, KeyCap, Panel, PanelHead } from '../app/ui'

const ENDPOINT_IDS: EndpointId[] = ['self', 'cf']
const ENDPOINT_NAME: Record<EndpointId, string> = { self: '自建', cf: 'Cloudflare' }

type Section = 'profile' | 'network' | 'appearance' | 'shortcuts' | 'about'

const SECTIONS: { value: Section; label: string }[] = [
  { value: 'profile', label: '个人资料' },
  { value: 'network', label: '网络与隧道' },
  { value: 'appearance', label: '外观' },
  { value: 'shortcuts', label: '快捷键' },
  { value: 'about', label: '关于' },
]

const SHORTCUT_ROWS: { action: string; label: string }[] = [
  { action: 'ptt', label: '按键说话' },
  { action: 'mute', label: '静音麦克风' },
  { action: 'deafen', label: '关闭扬声器' },
  { action: 'voice', label: '打开 / 关闭语音面板' },
  { action: 'invite', label: '复制房间码' },
  { action: 'window', label: '显示 / 隐藏主窗口' },
]

const HELP: { label: string; detail: string }[] = [
  { label: '怎么联机', detail: '房主创建房间并把房间码发给你；在大厅输入房间码即可' },
  { label: '语音没有声音', detail: '检查浏览器是否允许麦克风；浏览器要求先有一次点击才能出声' },
  { label: '游戏怎么连', detail: '在隧道页添加端口映射，把本机端口转发到对端的回环地址' },
]

export function Settings() {
  const [section, setSection] = useState<Section>('profile')
  const profile = useStore(app, (state) => state.profile)
  const prefs = useStore(app, (state) => state.prefs)
  const backend = useStore(app, (state) => state.backend)
  const relayLatency = useStore(app, (state) => state.relayLatency)
  const desktopAvailable = useStore(app, (state) => state.desktop.available)

  return (
    <div className="grid min-h-0 min-w-[1024px] flex-1 grid-cols-[212px_minmax(0,1fr)] gap-3 px-3 pt-4 pb-3">
      {/* ── 分区导航 ─────────────────────────────────────────────── */}
      <aside className="flex min-h-0 flex-col gap-3">
        <Panel className="flex-1">
          <div className="p-3">
            <GlassTabs
              aria-label="设置分区"
              orientation="vertical"
              size="md"
              value={section}
              onValueChange={(next) => setSection(next as Section)}
              options={SECTIONS}
              className="w-full"
            />
          </div>
          <div className="mt-auto border-t border-[var(--hairline)] px-4 py-3">
            <Eyebrow>帮助</Eyebrow>
            <div className="mt-2 flex flex-col">
              {HELP.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => toast(item.label, { description: item.detail })}
                  className="press flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left hover:bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)]"
                >
                  <span className="text-[11px] text-[var(--text-soft)]">{item.label}</span>
                  <HugeiconsIcon icon={ArrowRight01Icon} className="size-3 text-[var(--text-faint)]" />
                </button>
              ))}
            </div>
          </div>
          <div className="border-t border-[var(--hairline)] px-5 py-4">
            <Eyebrow>当前版本</Eyebrow>
            <p className="mt-1 font-mono text-[11px] text-[var(--text-soft)]">{APP_VERSION} (2026.12.13)</p>
            <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              无需登录
              <br />
              昵称、头像与设置只存在本机
            </p>
          </div>
        </Panel>

        <Panel>
          <div className="flex flex-col gap-2 p-4">
            <div className="flex items-center gap-2.5">
              <Avatar initial={initialOf(profile.name)} color={profile.color} avatar={profile.avatar} size="md" ring />
              <div className="min-w-0">
                <p className="truncate text-[12px] font-semibold">{profile.name}</p>
                <p className="truncate font-mono text-[10px] text-[var(--text-faint)]">{profile.device}</p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Chip tone="good">本机身份</Chip>
              <Chip>好友码 {prettyCode(profile.id)}</Chip>
            </div>
          </div>
        </Panel>
      </aside>

      {/* ── 分区内容 ─────────────────────────────────────────────── */}
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1 [&>*]:shrink-0">
        {section === 'profile' ? <ProfileSection /> : null}
        {section === 'network' ? <NetworkSection backend={backend} prefs={prefs} relayLatency={relayLatency} desktopAvailable={desktopAvailable} /> : null}
        {section === 'appearance' ? <AppearanceSection prefs={prefs} /> : null}
        {section === 'shortcuts' ? <ShortcutsSection shortcuts={prefs.shortcuts} /> : null}
        {section === 'about' ? <AboutSection backend={backend} /> : null}
      </div>
    </div>
  )
}

function ProfileSection() {
  const profile = useStore(app, (state) => state.profile)
  const prefs = useStore(app, (state) => state.prefs)
  const [name, setName, nameRef] = useInputValue(profile.name)
  const [device, setDevice, deviceRef] = useInputValue(profile.device)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setName(profile.name)
    setDevice(profile.device)
  }, [profile.name, profile.device, setName, setDevice])

  const commitName = () => {
    const value = nameRef.current
    const error = validateName(value)
    if (error) {
      toast.error('昵称没保存', { description: error })
      setName(profile.name)
      return
    }
    if (value.trim() !== profile.name) setProfileName(value)
  }

  const commitDevice = () => {
    const next = deviceRef.current.trim().slice(0, 40)
    if (!next) {
      setDevice(profile.device)
      return
    }
    if (next !== profile.device) void updateProfile({ device: next })
  }

  const upload = async (file: File | undefined) => {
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

  return (
    <>
      <Panel>
        <PanelHead title="个人资料" meta="房间与好友列表里显示的名字" />
        <div className="px-5 pb-5">
          <div className="flex flex-wrap items-start gap-4">
            <div className="flex flex-col items-center gap-1.5">
              <Avatar initial={initialOf(name || profile.name)} color={profile.color} avatar={profile.avatar} size="xl" ring />
              <input
                ref={fileInput}
                type="file"
                accept="image/*"
                className="hidden"
                aria-label="选择头像图片"
                onChange={(event) => {
                  void upload(event.target.files?.[0])
                  event.target.value = ''
                }}
              />
              <div className="mt-1 flex items-center gap-1">
                <GlassButton size="sm" icon={<HugeiconsIcon icon={Image01Icon} />} onClick={() => fileInput.current?.click()}>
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
            </div>
            <div className="min-w-[240px] flex-1">
              <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-soft)]">昵称</label>
              <GlassInput
                size="lg"
                className="w-full"
                value={name}
                onValueChange={setName}
                maxLength={16}
                start={<HugeiconsIcon icon={UserIcon} />}
                aria-label="昵称"
                onBlur={commitName}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitName()
                }}
              />
              <p className="mt-1.5 text-[10.5px] text-[var(--text-faint)]">2–16 个字符，回车或点别处保存</p>
            </div>
          </div>

          <Divider className="my-5" />

          <Eyebrow>头像颜色</Eyebrow>
          <div className="mt-2 flex items-center gap-2">
            {AVATAR_COLORS.map((item) => (
              <button
                key={item}
                type="button"
                aria-label={`选择颜色 ${item}`}
                onClick={() => void updateProfile({ color: item })}
                className="press grid size-8 place-items-center rounded-full"
                style={{
                  background: `linear-gradient(150deg, ${item}, color-mix(in srgb, ${item} 50%, #05060a))`,
                  boxShadow: profile.color === item ? `0 0 0 2px var(--background), 0 0 0 3.5px ${item}` : 'none',
                }}
              >
                {profile.color === item ? <span className="size-1.5 rounded-full bg-white" /> : null}
              </button>
            ))}
            <span className="ml-2 text-[10.5px] text-[var(--text-faint)]">没有上传头像时，用昵称首字加这个颜色</span>
          </div>

          <Divider className="my-5" />

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-soft)]">本机设备名</label>
              <GlassInput
                size="md"
                className="w-full"
                value={device}
                onValueChange={setDevice}
                maxLength={40}
                aria-label="设备名"
                onBlur={commitDevice}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitDevice()
                }}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-soft)]">我的好友码</label>
              <GlassButton
                size="md"
                className="w-full justify-between"
                icon={<HugeiconsIcon icon={Copy01Icon} />}
                onClick={() => void copyText(profile.id, '好友码')}
              >
                <span className="font-mono tracking-[0.16em]">{prettyCode(profile.id)}</span>
              </GlassButton>
            </div>
          </div>
          <p className="mt-3 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            不需要登录：昵称、头像与设备名只保存在这台设备上。加入房间后，昵称、头像、头像色和设备名会告诉同房间的对端，并显示在大厅的房间列表与好友列表里。
          </p>
        </div>
      </Panel>

      <Panel>
        <PanelHead title="默认房间设置" meta="新建房间时套用" />
        <div className="grid gap-x-8 gap-y-4 px-5 pb-5 sm:grid-cols-2">
          <Switch size="sm" label="创建时开启语音" description="进入房间自动加入语音频道" checked={prefs.defaultVoice} onChange={(next) => setPref('defaultVoice', next)} />
          <Switch size="sm" label="默认仅好友可加入" description="新建的房间默认上锁" checked={prefs.defaultFriendsOnly} onChange={(next) => setPref('defaultFriendsOnly', next)} />
          <Switch size="sm" label="自动接受好友邀请" description="收到邀请后直接进入房间" checked={prefs.autoAcceptInvites} onChange={(next) => setPref('autoAcceptInvites', next)} />
          <Switch size="sm" label="创建后自动复制房间码" description="方便直接发给朋友" checked={prefs.copyCodeOnCreate} onChange={(next) => setPref('copyCodeOnCreate', next)} />
        </div>
      </Panel>
    </>
  )
}

function NetworkSection({
  backend,
  prefs,
  relayLatency,
  desktopAvailable,
}: {
  backend: ReturnType<typeof app.get>['backend']
  prefs: ReturnType<typeof app.get>['prefs']
  relayLatency: { cf: number; self: number }
  desktopAvailable: boolean
}) {
  const [checking, setChecking] = useState(false)
  const session = useStore(app, (state) => state.session)

  const recheck = async () => {
    setChecking(true)
    const result = await measureRelays()
    setChecking(false)
    const text = (value: number) => (value < 0 ? '不可达' : `${value} ms`)
    toast.success('网络自检完成', {
      description: ENDPOINT_IDS.filter(configured)
        .map((id) => `${ENDPOINT_NAME[id]} ${text(result[id])}`)
        .join(' · '),
    })
  }

  return (
    <>
      <Panel>
        <PanelHead title="隧道" meta="影响联机成功率" />
        <div className="px-5 pb-5">
          <div className="flex flex-wrap items-end gap-3">
            <GlassSelect
              label="默认中继"
              className="w-[280px]"
              value={prefs.relay}
              onValueChange={(next) => next && setRelayPreference(next as RelayPreference)}
              options={[
                { value: 'auto', label: '自动（自建优先）' },
                ...ENDPOINT_IDS.filter(configured).map((id) => ({
                  value: id,
                  label: `只用${ENDPOINT_NAME[id]}${relayLatency[id] > 0 ? ` · ${relayLatency[id]} ms` : ''}`,
                })),
              ]}
            />
            <GlassButtonGroup aria-label="网络操作" size="lg">
              <GlassButtonGroupItem aria-label="重新测速" reveal="测速" onClick={() => void recheck()} disabled={checking}>
                <HugeiconsIcon icon={RefreshIcon} className={checking ? 'animate-spin' : undefined} />
              </GlassButtonGroupItem>
              <GlassButtonGroupItem aria-label="端口映射" reveal="端口" onClick={() => navigate('tunnel')}>
                <HugeiconsIcon icon={Shield01Icon} />
              </GlassButtonGroupItem>
            </GlassButtonGroup>
          </div>

          <Divider className="my-5" />

          <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
            <Switch
              size="sm"
              label="开机自动启动"
              description={desktopAvailable ? '登录后在托盘后台运行' : '只有桌面端支持'}
              checked={prefs.autostart}
              disabled={!desktopAvailable}
              onChange={(next) => setPref('autostart', next)}
            />
            <Switch
              size="sm"
              label="最小化 / 关闭窗口时隐藏到托盘"
              description={desktopAvailable ? '不中断正在进行的房间' : '只有桌面端支持'}
              checked={prefs.tray}
              disabled={!desktopAvailable}
              onChange={(next) => setPref('tray', next)}
            />
          </div>
          {!desktopAvailable ? (
            <p className="mt-3 text-[10.5px] text-[var(--text-faint)]">在浏览器里打开时没有托盘与开机自启；用桌面端打开后可用。</p>
          ) : null}
        </div>
      </Panel>

      <Panel>
        <PanelHead
          title="网络自检"
          meta={backend.reachable ? `后端 ${backend.latency} ms` : '后端不可达'}
          actions={<Chip tone={backend.reachable ? 'good' : 'bad'}>{backend.reachable ? '可达' : '不可达'}</Chip>}
        />
        <div className="px-5 pb-4">
          <ul className="flex flex-col gap-2.5">
            <Check ok={backend.reachable} label="后端" detail={backend.error || `配置与房间列表 · ${backend.latency} ms`} />
            {ENDPOINT_IDS.filter(configured).map((id) => (
              <Check
                key={id}
                ok={relayLatency[id] > 0}
                label={`${ENDPOINT_NAME[id]}中继`}
                detail={relayLatency[id] > 0 ? `${relayLatency[id]} ms` : relayLatency[id] < 0 ? '不可达' : '尚未测速'}
              />
            ))}
            <Check
              ok={Boolean(backend.config && backend.config.stun.length > 0)}
              label="STUN（打洞用）"
              detail={backend.config ? backend.config.stun.map((server) => server.urls).join('、') : '读取配置失败'}
            />
            <Check
              ok={Boolean(backend.config && backend.config.turn.length > 0)}
              label="TURN"
              detail={backend.config ? (backend.config.turn.length > 0 ? `${backend.config.turn.length} 个已配置` : '未配置：原生端打洞失败后直接落到中继') : '读取配置失败'}
            />
            <Check
              ok={Boolean(session && session.link.phase === 'ready')}
              label="当前链路"
              detail={session ? (session.link.phase === 'ready' ? `${linkLabel(session.link)} · RTT ${session.rtt} ms` : session.linkError || '尚未建立') : '不在房间中'}
            />
          </ul>
          <div className="mt-4 flex items-center gap-2">
            <GlassButton size="md" icon={<HugeiconsIcon icon={RefreshIcon} />} onClick={() => void recheck()} disabled={checking}>
              {checking ? '检测中' : '重新检测'}
            </GlassButton>
            <span className="text-[10.5px] text-[var(--text-faint)]">端口映射在隧道页管理</span>
          </div>
        </div>
      </Panel>
    </>
  )
}

function AppearanceSection({ prefs }: { prefs: ReturnType<typeof app.get>['prefs'] }) {
  const fileInput = useRef<HTMLInputElement>(null)

  return (
    <>
      <Panel>
        <PanelHead title="主题" meta="立即生效" actions={<HugeiconsIcon icon={PaletteIcon} className="size-4 text-[var(--text-faint)]" />} />
        <div className="px-5 pb-5">
          <div className="flex flex-wrap items-center gap-3">
            <GlassTabs
              aria-label="主题"
              size="lg"
              value={prefs.theme}
              onValueChange={(next) => setPref('theme', next as 'dark' | 'light')}
              options={[
                { value: 'dark', label: '深色', icon: <HugeiconsIcon icon={Moon02Icon} /> },
                { value: 'light', label: '浅色', icon: <HugeiconsIcon icon={Sun01Icon} /> },
              ]}
            />
            <span className="text-[11px] text-[var(--text-faint)]">玻璃材质会自动适配背景亮度</span>
          </div>

          <Divider className="my-5" />

          <Eyebrow>玻璃染色</Eyebrow>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <GlassTabs
              aria-label="玻璃染色"
              size="md"
              value={prefs.tint}
              onValueChange={(next) => setPref('tint', next as 'auto' | 'cool' | 'warm')}
              options={[
                { value: 'auto', label: '跟随主题' },
                { value: 'cool', label: '冷白' },
                { value: 'warm', label: '暖白' },
              ]}
            />
            <span className="text-[10.5px] text-[var(--text-faint)]">只改变玻璃的色调，不改组件本身</span>
          </div>
        </div>
      </Panel>

      <Panel>
        <PanelHead title="自定义背景" meta="玻璃会折射它" />
        <div className="px-5 pb-5">
          <input
            ref={fileInput}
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
          <div className="flex flex-wrap items-center gap-2">
            <GlassButton size="lg" icon={<HugeiconsIcon icon={Image01Icon} />} onClick={() => fileInput.current?.click()}>
              {prefs.backgroundImage ? '更换图片' : '选择图片'}
            </GlassButton>
            {prefs.backgroundImage ? (
              <GlassButton size="lg" onClick={() => void clearBackgroundImage()}>
                恢复极光
              </GlassButton>
            ) : null}
            <span className="text-[10.5px] text-[var(--text-faint)]">图片会压到最长边 2560 像素并存在本机，不上传</span>
          </div>
          {prefs.backgroundImage ? (
            <div className="mt-4 max-w-[420px]">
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
        </div>
      </Panel>

      <Panel>
        <PanelHead title="动效与信息" />
        <div className="grid gap-x-8 gap-y-4 px-5 pb-5 sm:grid-cols-2">
          <Switch size="sm" label="减少动态效果" description="极光、页面切换与光点不再动画" checked={prefs.reduceMotion} onChange={(next) => setPref('reduceMotion', next)} />
          <Switch size="sm" label="房间动态通知" description="邀请、对端进出与网络波动" checked={prefs.notifications} onChange={(next) => setPref('notifications', next)} />
          <Switch size="sm" label="显示延迟数值" description="在房间列表显示毫秒数" checked={prefs.showPing} onChange={(next) => setPref('showPing', next)} />
        </div>
      </Panel>
    </>
  )
}

function ShortcutsSection({ shortcuts }: { shortcuts: Record<string, string> }) {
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
    <Panel>
      <PanelHead title="快捷键" meta="按键说话是单键，其余是组合键" />
      <div className="px-5 pb-5">
        {SHORTCUT_ROWS.map((row) => {
          const keys = (shortcuts[row.action] ?? '').split('+').filter(Boolean)
          return (
            <div key={row.action} className="flex items-center justify-between gap-3 rounded-2xl px-3 py-2.5 hover:bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)]">
              <span className="text-[12px] text-[var(--text-soft)]">{row.label}</span>
              <span className="flex items-center gap-1.5">
                {keys.length === 0 ? <span className="text-[10.5px] text-[var(--text-faint)]">未设置</span> : null}
                {keys.map((key, index) => (
                  <span key={`${key}-${index}`} className="flex items-center gap-1.5">
                    {index > 0 ? <span className="text-[9px] text-[var(--text-faint)]">+</span> : null}
                    <KeyCap>{key}</KeyCap>
                  </span>
                ))}
                <GlassButton size="sm" className="ml-2" onClick={() => setListening(row.action)}>
                  {listening === row.action ? '按下…' : '修改'}
                </GlassButton>
              </span>
            </div>
          )
        })}
        <p className="mt-3 px-3 text-[10.5px] text-[var(--text-faint)]">
          在输入框里打字时快捷键不触发。桌面端会把带修饰键的组合键注册为全局快捷键；按键说话是单键，只在窗口内生效。
        </p>
      </div>
    </Panel>
  )
}

function AboutSection({ backend }: { backend: ReturnType<typeof app.get>['backend'] }) {
  return (
    <>
      <Panel>
        <PanelHead title="关于 Tessara" meta="本机构建" />
        <div className="px-5 pb-5">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <p className="text-[22px] leading-none font-semibold tracking-tight">Tessara</p>
              <p className="mt-1 text-[11.5px] text-[var(--text-soft)]">把朋友的电脑拉进同一个局域网。</p>
            </div>
            <div className="ml-auto flex items-center gap-2">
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
                icon={<HugeiconsIcon icon={Download01Icon} />}
                onClick={() =>
                  toast('更新日志', {
                    description: '0.9.4：房间聊天、在线房间与好友、端口映射、自定义背景、托盘常驻；引擎与浏览器之间新增链路 RTT 与聊天回执',
                  })
                }
              >
                更新日志
              </GlassButton>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-4 border-t border-[var(--hairline)] pt-4 sm:grid-cols-4">
            <Info label="版本" value={APP_VERSION} mono />
            <Info label="协议" value={backend.version?.protocol ?? 'mesh-v1'} mono />
            <Info label="房间上限" value={`${backend.version?.maxPeers ?? 2} 台`} mono />
            <Info label="后端版本" value={backend.version?.version ?? '—'} mono />
          </div>

          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-[var(--hairline)] px-3 py-2.5">
            <HugeiconsIcon icon={InformationCircleIcon} className="mt-0.5 size-4 shrink-0 text-[var(--text-faint)]" />
            <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              两台设备在同一局域网时会自动建立直连（WebRTC），语音、聊天与端口转发不经过中继；否则走中继。两台桌面端之间会先尝试 UDP P2P。
              浏览器端不能监听本机端口：端口映射与启动游戏需要桌面端。
            </p>
          </div>
        </div>
      </Panel>

      <Panel>
        <PanelHead title="本地数据" meta="仅本机" />
        <div className="px-5 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <GlassButton size="md" onClick={() => void exportDiagnostics()}>
              导出诊断包
            </GlassButton>
            <GlassDialog alert>
              <GlassDialogTrigger size="md" icon={<HugeiconsIcon icon={Delete02Icon} />}>
                清除本地缓存
              </GlassDialogTrigger>
              <GlassDialogContent>
                <GlassDialogTitle>清除本地缓存？</GlassDialogTitle>
                <GlassDialogDescription>
                  会删除房间历史、日志、诊断时间轴与自定义背景。昵称、头像、好友与端口映射保留。
                </GlassDialogDescription>
                <GlassDialogFooter>
                  <GlassDialogClose>取消</GlassDialogClose>
                  <GlassDialogClose variant="solid" onClick={() => void clearCache()}>
                    清除缓存
                  </GlassDialogClose>
                </GlassDialogFooter>
              </GlassDialogContent>
            </GlassDialog>
            <span className="text-[10.5px] text-[var(--text-faint)]">诊断包含状态与最近 500 行日志，不含任何密钥</span>
          </div>

          <Divider className="my-4" />

          <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--text-faint)]">
            <button
              type="button"
              className="press inline-flex items-center gap-1 hover:text-[var(--text-strong)]"
              onClick={() => toast('许可与第三方组件', { description: 'Liquid Glass UI (MIT) · UI SDK · Hugeicons · RNNoise (BSD) · Opus (WebCodecs)' })}
            >
              许可与第三方组件
              <HugeiconsIcon icon={ArrowRight01Icon} className="size-3" />
            </button>
            <span className="opacity-40">·</span>
            <span>© 2026 Tessara</span>
          </div>
        </div>
      </Panel>
    </>
  )
}

function Info({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="text-[9.5px] tracking-[0.12em] text-[var(--text-faint)] uppercase">{label}</p>
      <p className={mono ? 'mt-0.5 font-mono text-[11.5px] font-medium' : 'mt-0.5 text-[11.5px] font-medium'}>{value}</p>
    </div>
  )
}

function Check({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className={`mt-1 size-1.5 shrink-0 rounded-full ${ok ? 'bg-emerald-400' : 'bg-amber-400'}`} />
      <div className="min-w-0">
        <p className="text-[11.5px] font-medium">{label}</p>
        <p className="mt-0.5 font-mono text-[10px] text-[var(--text-faint)]">{detail}</p>
      </div>
    </li>
  )
}
