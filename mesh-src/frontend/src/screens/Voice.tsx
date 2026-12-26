import {
  HeadphonesIcon,
  KeyboardIcon,
  Mic01Icon,
  MusicNote01Icon,
  RefreshIcon,
  Speaker01Icon,
  VolumeHighIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useState } from 'react'

import { GlassButton, GlassButtonGroup, GlassButtonGroupItem, GlassCard, GlassTabs } from '@/components/liquid-glass'
import {
  GlassPopover,
  GlassPopoverClose,
  GlassPopoverContent,
  GlassPopoverTitle,
  GlassPopoverTrigger,
} from '@/components/liquid-glass/glass-popover'
import { GlassSelect } from '@/components/liquid-glass/glass-select'
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider'
import { Switch } from '@/components/liquid-glass/controls/Switch'

import { navigate, playTestTone, refreshDevices, retryVoice, setShortcut, setVoiceOptions, toggleMonitor } from '@/core/actions'
import { initialOf } from '@/core/profile'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import type { Member } from '@/data/types'
import { Avatar, Chip, Divider, Eyebrow, KeyCap, LevelMeter, Panel, PanelHead, PingBars, Sparkline } from '../app/ui'

const QUALITY = [
  { value: '64000', label: '高 · 64 kbps' },
  { value: '32000', label: '标准 · 32 kbps' },
  { value: '16000', label: '省流量 · 16 kbps' },
]

const SHORTCUT_ROWS: { action: string; label: string }[] = [
  { action: 'ptt', label: '按键说话' },
  { action: 'mute', label: '静音麦克风' },
  { action: 'deafen', label: '关闭扬声器' },
  { action: 'voice', label: '打开 / 关闭语音面板' },
  { action: 'invite', label: '复制房间码' },
]

function dbOf(level: number): number {
  return Math.round((level / 100) * 60 - 60)
}

export function Voice() {
  const [listening, setListening] = useState(false)

  const options = useStore(app, (state) => state.session?.voice.options ?? state.prefs.voice)
  const shortcuts = useStore(app, (state) => state.prefs.shortcuts)
  const voiceState = useStore(app, (state) => state.session?.voice.state ?? 'idle')
  const voiceError = useStore(app, (state) => state.session?.voice.error ?? '')
  const monitoring = useStore(app, (state) => state.session?.monitoring ?? false)
  const members = useStore(app, (state) => state.session?.members ?? [])
  const stats = useStore(app, (state) => state.session?.voice.stats ?? { sent: 0, received: 0, decoded: 0, played: 0, lost: 0, jitterMs: 0, underruns: 0, bufferMs: 0 })
  const rtt = useStore(app, (state) => state.session?.rtt ?? 0)
  const rttHistory = useStore(app, (state) => state.session?.rttHistory ?? [])
  const devices = useStore(app, (state) => state.devices)
  const meters = useStore(app, (state) => state.meters)
  const desktopAvailable = useStore(app, (state) => state.desktop.available)

  useEffect(() => {
    if (!listening) return
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      const label = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key
      setListening(false)
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(label)) return
      setShortcut('ptt', label)
    }
    window.addEventListener('keydown', onKey, { once: true })
    return () => window.removeEventListener('keydown', onKey)
  }, [listening])

  const inputs = devices.inputs.filter((device) => device.deviceId)
  const outputs = devices.outputs.filter((device) => device.deviceId)
  const total = stats.received + stats.lost
  const loss = total > 0 ? ((stats.lost / total) * 100).toFixed(1) : '0.0'

  const stateChip =
    voiceState === 'on' ? (
      <Chip tone="good">正在收音 {dbOf(meters.local)} dB</Chip>
    ) : voiceState === 'starting' ? (
      <Chip tone="warn">启动中</Chip>
    ) : voiceState === 'failed' ? (
      <Chip tone="bad">不可用</Chip>
    ) : (
      <Chip>未加入语音</Chip>
    )

  return (
    <div className="grid min-h-0 min-w-[1024px] flex-1 grid-cols-[minmax(0,1fr)_336px] gap-3 px-3 pt-4 pb-3">
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1 [&>*]:shrink-0">
        {/* ── 麦克风 ─────────────────────────────────────────────── */}
        <Panel>
          <PanelHead
            title="麦克风"
            meta={`输入 · 48 kHz · ${options.stereo ? '立体声' : '单声道'}`}
            actions={
              <div className="flex items-center gap-2">
                {stateChip}
                {voiceState === 'failed' ? (
                  <GlassButton size="sm" onClick={() => void retryVoice()}>
                    重试
                  </GlassButton>
                ) : null}
              </div>
            }
          />
          <div className="px-5 pb-4">
            {voiceError ? <p className="mb-3 text-[11px] text-rose-400">{voiceError}</p> : null}
            <div className="flex flex-wrap items-end gap-3">
              <GlassSelect
                label="输入设备"
                className="w-[340px]"
                value={options.inputDeviceId}
                onValueChange={(next) => void setVoiceOptions({ inputDeviceId: next ?? '' })}
                options={[{ value: '', label: '默认麦克风' }, ...inputs.map((device) => ({ value: device.deviceId, label: device.label || `麦克风 ${device.deviceId.slice(0, 6)}` }))]}
              />
              <GlassButtonGroup aria-label="麦克风控制" size="lg">
                <GlassButtonGroupItem
                  aria-label={monitoring ? '停止试听' : '试听麦克风'}
                  reveal="试听"
                  onClick={toggleMonitor}
                  className={monitoring ? 'text-[var(--brand)]' : undefined}
                >
                  <HugeiconsIcon icon={Mic01Icon} />
                </GlassButtonGroupItem>
                <GlassButtonGroupItem aria-label="麦克风增益归零" reveal="归零" onClick={() => void setVoiceOptions({ inputGain: 100 })}>
                  <HugeiconsIcon icon={VolumeHighIcon} />
                </GlassButtonGroupItem>
                <GlassButtonGroupItem aria-label="刷新设备列表" reveal="刷新" onClick={() => void refreshDevices()}>
                  <HugeiconsIcon icon={RefreshIcon} />
                </GlassButtonGroupItem>
              </GlassButtonGroup>
            </div>

            <div className="mt-4 rounded-2xl border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--text-strong)_3%,transparent)] p-3">
              <div className="flex items-center justify-between">
                <Eyebrow>输入电平</Eyebrow>
                <span className="font-mono text-[10px] text-[var(--text-faint)]">
                  当前 {dbOf(meters.local)} dB · 阈值 {dbOf(options.sensitivity)} dB
                </span>
              </div>
              <div className="mt-2">
                <LevelMeter level={voiceState === 'on' ? meters.local : 0} bars={44} />
              </div>
              <div className="mt-3">
                <RangeSlider
                  label="输入灵敏度"
                  size="sm"
                  value={options.sensitivity}
                  onChange={(next) => void setVoiceOptions({ sensitivity: next })}
                  startIcon="none"
                  endIcon="none"
                />
              </div>
              <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                语音激活时，电平高于 {options.sensitivity}%（{dbOf(options.sensitivity)} dB）的声音才会被发送；低于阈值后还会保留约 0.35 秒尾音。安静时发送静音帧（不断开语音流），键盘声、风扇声不会被对方听到，整句话也不会被切得一卡一卡。
              </p>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <GlassTabs
                aria-label="收音模式"
                size="md"
                value={options.mode}
                onValueChange={(next) => void setVoiceOptions({ mode: next as 'vad' | 'ptt', pttActive: false })}
                options={[
                  { value: 'vad', label: '语音激活' },
                  { value: 'ptt', label: '按键说话' },
                ]}
              />
              {options.mode === 'ptt' ? (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-[var(--text-faint)]">按键</span>
                  <button
                    type="button"
                    onClick={() => setListening(true)}
                    className="press inline-flex h-8 min-w-[56px] items-center justify-center rounded-full border border-[var(--panel-border)] px-3 font-mono text-[11px] font-semibold text-[var(--text-strong)] hover:bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)]"
                  >
                    {listening ? '按下…' : shortcuts.ptt || '未设置'}
                  </button>
                  <span className="text-[10.5px] text-[var(--text-faint)]">点击后按任意键重新绑定</span>
                </div>
              ) : (
                <span className="text-[11px] text-[var(--text-faint)]">检测到人声时自动开麦，低于阈值后保留约 0.35 秒尾音再静音</span>
              )}
            </div>

            <Divider className="my-4" />

            <div className="grid grid-cols-2 gap-x-6 gap-y-3">
              <Switch
                size="sm"
                label="AI 降噪"
                description="RNNoise 神经网络，滤除键盘、风扇与机械声"
                checked={options.rnnoise}
                onChange={(next) => void setVoiceOptions({ rnnoise: next })}
              />
              <Switch
                size="sm"
                label="回声消除"
                description="外放时防止对方听到自己"
                checked={options.echoCancellation}
                onChange={(next) => void setVoiceOptions({ echoCancellation: next })}
              />
              <Switch
                size="sm"
                label="自动增益"
                description="说话轻时自动补音量"
                checked={options.autoGainControl}
                onChange={(next) => void setVoiceOptions({ autoGainControl: next })}
              />
              <Switch
                size="sm"
                label="立体声采集"
                description="保留左右声道，占用双倍带宽"
                checked={options.stereo}
                onChange={(next) => void setVoiceOptions({ stereo: next })}
              />
            </div>
            <p className="mt-3 text-[10.5px] text-[var(--text-faint)]">回声消除、自动增益、立体声与输入设备会重新申请麦克风；其余开关即时生效。</p>
          </div>
        </Panel>

        {/* ── 扬声器 ─────────────────────────────────────────────── */}
        <Panel>
          <PanelHead title="扬声器" meta="输出 · 房间混音" actions={<Chip>峰值 {dbOf(meters.remote)} dB</Chip>} />
          <div className="px-5 pb-4">
            <div className="flex flex-wrap items-end gap-3">
              <GlassSelect
                label="输出设备"
                className="w-[340px]"
                value={options.outputDeviceId}
                onValueChange={(next) => void setVoiceOptions({ outputDeviceId: next ?? '' })}
                options={[{ value: '', label: '默认扬声器' }, ...outputs.map((device) => ({ value: device.deviceId, label: device.label || `扬声器 ${device.deviceId.slice(0, 6)}` }))]}
              />
              <GlassButton size="lg" icon={<HugeiconsIcon icon={Speaker01Icon} />} onClick={() => void playTestTone()}>
                播放测试音
              </GlassButton>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <RangeSlider
                  label="语音音量"
                  size="sm"
                  value={options.outputVolume}
                  onChange={(next) => void setVoiceOptions({ outputVolume: next })}
                  startIcon="none"
                  endIcon="none"
                />
                <p className="mt-1 text-[10.5px] text-[var(--text-faint)]">房间里对端的声音</p>
              </div>
              <div>
                <RangeSlider
                  label="麦克风增益"
                  size="sm"
                  value={options.inputGain}
                  min={0}
                  max={200}
                  onChange={(next) => void setVoiceOptions({ inputGain: next })}
                  startIcon="none"
                  endIcon="none"
                  color="#8b7bff"
                />
                <p className="mt-1 text-[10.5px] text-[var(--text-faint)]">发给对端之前放大自己的声音，100% 为原始音量</p>
              </div>
            </div>

            <Divider className="my-4" />

            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[12px] font-medium text-[var(--text-soft)]">音质</span>
              <GlassTabs aria-label="音质" size="md" value={String(options.bitrate)} onValueChange={(next) => void setVoiceOptions({ bitrate: Number(next) })} options={QUALITY} />
              <span className="text-[10.5px] text-[var(--text-faint)]">
                Opus · 已发 {stats.sent} 帧 / 已收 {stats.received} 帧
              </span>
            </div>
          </div>
        </Panel>
      </div>

      {/* ── 右栏 ──────────────────────────────────────────────────── */}
      <aside className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1 [&>*]:shrink-0">
        <Panel className="flex-1">
          <PanelHead
            title="语音频道"
            meta={`${members.length} 人`}
            actions={<Chip tone={voiceState === 'on' ? 'good' : 'quiet'}>{voiceState === 'on' ? '已连接' : '未连接'}</Chip>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {members.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                <HugeiconsIcon icon={Mic01Icon} className="size-6 text-[var(--text-faint)]" />
                <p className="text-[12px] font-medium">还没有加入房间</p>
                <button type="button" className="press text-[11px] text-[var(--brand)] underline" onClick={() => navigate('lobby')}>
                  去大厅加入房间
                </button>
              </div>
            ) : (
              members.map((member) => (
                <MemberVoiceRow
                  key={member.id}
                  member={member}
                  volume={options.outputVolume}
                  deafened={options.deafened}
                  onVolume={(next) => void setVoiceOptions({ outputVolume: next })}
                  onDeafen={(next) => void setVoiceOptions({ deafened: next })}
                />
              ))
            )}
          </div>
        </Panel>

        <GlassCard className="p-4">
          <div className="flex items-center justify-between">
            <Eyebrow>语音链路</Eyebrow>
            <Chip tone="good">Opus {Math.round(options.bitrate / 1000)} kbps</Chip>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-[24px] leading-none font-semibold">{rtt || '—'}</span>
            <span className="text-[11px] text-[var(--text-soft)]">ms 链路 RTT</span>
            <span className="ml-auto text-[10px] text-[var(--text-faint)]">
              抖动 {stats.jitterMs} ms · 缓冲 {stats.bufferMs} ms
            </span>
          </div>
          <Sparkline data={rttHistory.length > 1 ? rttHistory : [0, 0]} color="#34d399" height={42} className="mt-2" />
          <div className="mt-2 grid grid-cols-3 gap-2 border-t border-[var(--hairline)] pt-2.5 text-center">
            <div>
              <p className="text-[9.5px] text-[var(--text-faint)]">采样率</p>
              <p className="font-mono text-[11px]">48 kHz</p>
            </div>
            <div>
              <p className="text-[9.5px] text-[var(--text-faint)]">声道</p>
              <p className="font-mono text-[11px]">{options.stereo ? '立体声' : '单声道'}</p>
            </div>
            <div>
              <p className="text-[9.5px] text-[var(--text-faint)]">丢包</p>
              <p className="font-mono text-[11px]">{loss}%</p>
            </div>
          </div>
        </GlassCard>

        <Panel>
          <PanelHead title="快捷键" meta={desktopAvailable ? '全局生效' : '窗口内生效'} actions={<HugeiconsIcon icon={KeyboardIcon} className="size-4 text-[var(--text-faint)]" />} />
          <div className="flex flex-col gap-2 px-5 pb-4">
            {SHORTCUT_ROWS.map((row) => (
              <ShortcutRow key={row.action} label={row.label} keys={(shortcuts[row.action] ?? '').split('+').filter(Boolean)} />
            ))}
            <Divider className="my-1" />
            <div className="flex items-center gap-2 text-[10.5px] text-[var(--text-faint)]">
              <HugeiconsIcon icon={MusicNote01Icon} className="size-3.5" />
              {desktopAvailable ? '带修饰键的组合键已注册为全局快捷键，游戏内也生效；按键说话是单键，只在窗口内生效' : '浏览器里只在窗口获得焦点时生效；桌面端可把组合键注册为全局快捷键'}
            </div>
          </div>
        </Panel>
      </aside>
    </div>
  )
}

function MemberVoiceRow({
  member,
  volume,
  deafened,
  onVolume,
  onDeafen,
}: {
  member: Member
  volume: number
  deafened: boolean
  onVolume: (value: number) => void
  onDeafen: (value: boolean) => void
}) {
  const state = member.voice === 'muted' ? '已静音' : member.voice === 'speaking' ? '说话中' : '在线'
  return (
    <div className="flex items-center gap-2.5 rounded-2xl px-3 py-2 hover:bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)]">
      <Avatar initial={initialOf(member.name)} color={member.color} avatar={member.avatar} size="sm" ring={member.voice === 'speaking'} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-semibold">{member.name}</p>
        <p className="flex items-center gap-1.5 text-[10px] text-[var(--text-faint)]">
          {member.self ? '本机' : <PingBars ping={member.ping || 999} />}
          {state}
        </p>
      </div>
      {member.self ? null : (
        <GlassPopover>
          <GlassPopoverTrigger className="size-8 !px-0" aria-label={`${member.name} 的音量`}>
            <HugeiconsIcon icon={VolumeHighIcon} />
          </GlassPopoverTrigger>
          <GlassPopoverContent over="edge" side="bottom" align="end" className="w-64">
            <GlassPopoverTitle>{member.name}</GlassPopoverTitle>
            <RangeSlider label="个人音量" size="sm" value={volume} min={0} max={100} onChange={onVolume} startIcon="none" endIcon="none" />
            <div className="flex items-center justify-between">
              <button
                type="button"
                className="press inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium text-rose-400 hover:bg-rose-500/10"
                onClick={() => onDeafen(!deafened)}
              >
                <HugeiconsIcon icon={HeadphonesIcon} className="size-4" />
                {deafened ? '取消本机静音' : '在本机静音'}
              </button>
              <GlassPopoverClose variant="solid">完成</GlassPopoverClose>
            </div>
          </GlassPopoverContent>
        </GlassPopover>
      )}
    </div>
  )
}

function ShortcutRow({ label, keys }: { label: string; keys: string[] }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11.5px] text-[var(--text-soft)]">{label}</span>
      <span className="flex items-center gap-1">
        {keys.length === 0 ? <span className="text-[10.5px] text-[var(--text-faint)]">未设置</span> : null}
        {keys.map((key, index) => (
          <span key={`${key}-${index}`} className="flex items-center gap-1">
            {index > 0 ? <span className="text-[9px] text-[var(--text-faint)]">+</span> : null}
            <KeyCap>{key}</KeyCap>
          </span>
        ))}
      </span>
    </div>
  )
}
