import {
  HeadphonesIcon,
  Mic01Icon,
  MicOff01Icon,
  Speaker01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useState } from 'react'

import { GlassButton, GlassTabs } from '@/components/liquid-glass'
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { toast } from '@/components/liquid-glass/glass-toast'

import { navigate, playTestTone, refreshDevices, retryVoice, setVoiceOptions, toggleMonitor } from '@/core/actions'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/device'
import type { VoiceStats } from '@/voice/session'

import { Sheet } from '../app/Sheet'
import {
  Avatar,
  Card,
  Chip,
  Divider,
  Eyebrow,
  IconButton,
  ListRow,
  Meter,
  PingBars,
  Section,
  SOFT_GLASS,
  Sparkline,
  Stat,
} from '../app/ui'

/** 不在房间时仓库里没有语音统计，用一份全零的顶替。 */
const IDLE_STATS: VoiceStats = { sent: 0, received: 0, decoded: 0, played: 0, lost: 0, jitterMs: 0, underruns: 0, bufferMs: 0 }

const QUALITY = [
  { value: '64000', label: '高' },
  { value: '32000', label: '标准' },
  { value: '16000', label: '省流量' },
]

/** 0–100 的电平换算成 dB（-60 dB 起步，0 dB 封顶）。 */
function dbOf(level: number): number {
  return Math.round((level / 100) * 60 - 60)
}

/** 浏览器还没给设备名（没授权）时，用设备号的前几位顶替。 */
function deviceLabel(device: MediaDeviceInfo, fallback: string): string {
  return device.label || `${fallback} ${device.deviceId.slice(0, 6)}`
}

export function Voice() {
  const [deviceSheet, setDeviceSheet] = useState<'input' | 'output' | null>(null)

  const inSession = useStore(app, (state) => state.session !== null)
  const options = useStore(app, (state) => state.session?.voice.options ?? state.prefs.voice)
  const voiceState = useStore(app, (state) => state.session?.voice.state ?? 'idle')
  const voiceError = useStore(app, (state) => state.session?.voice.error ?? '')
  const monitoring = useStore(app, (state) => state.session?.monitoring ?? false)
  const members = useStore(app, (state) => state.session?.members ?? [])
  const stats = useStore(app, (state) => state.session?.voice.stats ?? IDLE_STATS)
  const rtt = useStore(app, (state) => state.session?.rtt ?? 0)
  const rttHistory = useStore(app, (state) => state.session?.rttHistory ?? [])
  const devices = useStore(app, (state) => state.devices)
  const meters = useStore(app, (state) => state.meters)

  const inputs = devices.inputs.filter((device) => device.deviceId)
  const outputs = devices.outputs.filter((device) => device.deviceId)
  const inputDevice = inputs.find((device) => device.deviceId === options.inputDeviceId)
  const outputDevice = outputs.find((device) => device.deviceId === options.outputDeviceId)
  const voiceOn = voiceState === 'on'
  const talking = inSession && options.pttActive
  const total = stats.received + stats.lost
  const loss = total > 0 ? ((stats.lost / total) * 100).toFixed(1) : '0.0'

  const sheetRows =
    deviceSheet === 'output'
      ? [{ id: '', label: '默认扬声器' }, ...outputs.map((device) => ({ id: device.deviceId, label: deviceLabel(device, '扬声器') }))]
      : [{ id: '', label: '默认麦克风' }, ...inputs.map((device) => ({ id: device.deviceId, label: deviceLabel(device, '麦克风') }))]
  const sheetValue = deviceSheet === 'output' ? options.outputDeviceId : options.inputDeviceId

  const stateChip = voiceOn ? (
    <Chip tone="good">正在收音 {dbOf(meters.local)} dB</Chip>
  ) : voiceState === 'starting' ? (
    <Chip tone="warn">启动中</Chip>
  ) : voiceState === 'failed' ? (
    <Chip tone="bad">不可用</Chip>
  ) : (
    <Chip>未加入语音</Chip>
  )

  /** 按住说话：浏览器里没有全局按键，按钮按着的这段时间就是「按键」。没有会话时语音还没启动，不写这个瞬时开关。 */
  const holdToTalk = (active: boolean) => {
    if (inSession) void setVoiceOptions({ pttActive: active })
  }

  /** 页面在按住时切走：替用户松开按键，否则语音会话会一直开着麦。 */
  useEffect(
    () => () => {
      if (app.get().session?.voice.options.pttActive) void setVoiceOptions({ pttActive: false })
    },
    [],
  )

  return (
    <div className="page px-4 md:px-6">
      <div className="flex flex-col gap-5 pt-1 pb-[var(--page-bottom)] md:grid md:grid-cols-2 md:items-start md:gap-5">
        {/* ── 麦克风 ─────────────────────────────────────────────────── */}
        <Section
          title="麦克风"
          meta={`输入 · 48 kHz · ${options.stereo ? '立体声' : '单声道'}`}
          action={
            <div className="flex items-center gap-1.5">
              {stateChip}
              {voiceState === 'failed' ? (
                <GlassButton size="sm" onClick={() => void retryVoice()}>
                  重试
                </GlassButton>
              ) : null}
            </div>
          }
        >
          <Card className="p-4">
            {!inSession ? (
              <div className="mb-3 flex items-center gap-2 rounded-2xl bg-[color-mix(in_srgb,var(--brand)_10%,transparent)] px-3 py-2">
                <p className="text-[10.5px] leading-relaxed text-[var(--text-soft)]">进入房间后才会启动语音</p>
                <button
                  type="button"
                  className="tap ml-auto shrink-0 text-[11px] font-medium text-[var(--brand)]"
                  onClick={() => navigate('lobby')}
                >
                  去大厅
                </button>
              </div>
            ) : null}
            {voiceError ? <p className="mb-3 text-[11px] text-rose-500 dark:text-rose-400">{voiceError}</p> : null}

            <ListRow
              dense
              leading={
                <span className="grid size-9 place-items-center rounded-full bg-[color-mix(in_srgb,var(--text-strong)_7%,transparent)] text-[var(--text-soft)]">
                  <HugeiconsIcon icon={Mic01Icon} className="size-[18px]" />
                </span>
              }
              title="输入设备"
              detail={inputDevice ? deviceLabel(inputDevice, '麦克风') : '默认麦克风'}
              chevron
              onClick={() => setDeviceSheet('input')}
              className="-mx-1"
            />

            <div className="mt-3 rounded-2xl border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--text-strong)_3%,transparent)] p-3">
              <div className="flex items-center justify-between">
                <Eyebrow>输入电平</Eyebrow>
                <span className="font-mono text-[10px] text-[var(--text-faint)]">
                  {voiceOn ? `当前 ${dbOf(meters.local)} dB · 阈值 ${dbOf(options.sensitivity)} dB` : `阈值 ${dbOf(options.sensitivity)} dB`}
                </span>
              </div>
              <Meter bars={30} level={meters.local / 100} active={voiceOn} className="mt-2 h-12" />
              <div className="mt-3">
                <RangeSlider
                  label="输入灵敏度"
                  size="lg"
                  value={options.sensitivity}
                  onChange={(next) => void setVoiceOptions({ sensitivity: next })}
                  startIcon="none"
                  endIcon="none"
                />
              </div>
              <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                语音激活时，高于 {options.sensitivity}% 的声音才会被发送；低于阈值后保留约 0.35 秒尾音。安静时发送静音帧，键盘声、风扇声不会被对方听到，语音也不会一卡一卡。
              </p>
            </div>

            <div className="mt-3">
              <GlassTabs
                aria-label="收音模式"
                size="lg"
                className="w-full"
                value={options.mode}
                onValueChange={(next) => {
                  haptic('light')
                  void setVoiceOptions({ mode: next, pttActive: false })
                }}
                options={[
                  { value: 'vad', label: '语音激活' },
                  { value: 'ptt', label: '按键说话' },
                ]}
              />
            </div>

            {options.mode === 'ptt' ? (
              <button
                type="button"
                onPointerDown={() => {
                  haptic('medium')
                  holdToTalk(true)
                }}
                onPointerUp={() => holdToTalk(false)}
                onPointerLeave={() => holdToTalk(false)}
                onPointerCancel={() => holdToTalk(false)}
                className={cn(
                  'tap mt-3 flex h-16 w-full touch-none items-center justify-center gap-2 rounded-[22px] text-[15px] font-semibold select-none',
                  talking
                    ? 'bg-emerald-500/18 text-emerald-500 dark:text-emerald-400'
                    : 'border border-[var(--panel-border)] text-[var(--text-soft)]',
                )}
              >
                <HugeiconsIcon icon={talking ? Mic01Icon : MicOff01Icon} className="size-5" />
                {talking ? '正在说话…' : '按住说话'}
              </button>
            ) : (
              <p className="mt-2.5 px-1 text-[11px] text-[var(--text-faint)]">
                检测到人声时自动开麦，低于阈值后保留约 0.35 秒尾音再静音
              </p>
            )}

            <div className="mt-3 flex items-center gap-2">
              <GlassButton
                size="lg"
                className={`flex-1 ${SOFT_GLASS}`}
                material="tinted"
                icon={<HugeiconsIcon icon={options.muted ? MicOff01Icon : Mic01Icon} />}
                onClick={() => {
                  const next = !options.muted
                  haptic(next ? 'warning' : 'success')
                  void setVoiceOptions({ muted: next })
                  toast(next ? '麦克风已静音' : '麦克风已开启')
                }}
              >
                {options.muted ? '取消静音' : '静音'}
              </GlassButton>
              <IconButton
                label={monitoring ? '停止试听' : '试听麦克风'}
                tone={monitoring ? 'brand' : 'quiet'}
                onClick={() => {
                  haptic('light')
                  toggleMonitor()
                }}
              >
                <HugeiconsIcon icon={HeadphonesIcon} />
              </IconButton>
            </div>

            <Divider className="my-3.5" />

            <div className="flex flex-col gap-3">
              <Switch
                size="md"
                label="AI 降噪"
                description="滤除键盘、风扇与机械声"
                checked={options.rnnoise}
                onChange={(next) => void setVoiceOptions({ rnnoise: next })}
              />
              <Switch
                size="md"
                label="回声消除"
                description="外放时防止对方听到自己"
                checked={options.echoCancellation}
                onChange={(next) => void setVoiceOptions({ echoCancellation: next })}
              />
              <Switch
                size="md"
                label="自动增益"
                description="说话轻时自动补音量"
                checked={options.autoGainControl}
                onChange={(next) => void setVoiceOptions({ autoGainControl: next })}
              />
              <Switch
                size="md"
                label="立体声采集"
                description="保留左右声道，占用双倍带宽"
                checked={options.stereo}
                onChange={(next) => void setVoiceOptions({ stereo: next })}
              />
            </div>
            <p className="mt-3 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              回声消除、自动增益、立体声与输入设备会重新申请麦克风；其余开关即时生效。
            </p>
          </Card>
        </Section>

        {/* ── 扬声器 ─────────────────────────────────────────────────── */}
        <Section title="扬声器" meta="输出 · 房间混音">
          <Card className="p-4">
            <ListRow
              dense
              leading={
                <span className="grid size-9 place-items-center rounded-full bg-[color-mix(in_srgb,var(--text-strong)_7%,transparent)] text-[var(--text-soft)]">
                  <HugeiconsIcon icon={Speaker01Icon} className="size-[18px]" />
                </span>
              }
              title="输出设备"
              detail={outputDevice ? deviceLabel(outputDevice, '扬声器') : '默认扬声器'}
              chevron
              onClick={() => setDeviceSheet('output')}
              className="-mx-1"
            />

            <div className="mt-4 flex flex-col gap-4">
              <div>
                <RangeSlider
                  label="语音音量"
                  size="lg"
                  value={options.outputVolume}
                  onChange={(next) => void setVoiceOptions({ outputVolume: next })}
                  startIcon="none"
                  endIcon="none"
                />
                <p className="mt-1 text-[10.5px] text-[var(--text-faint)]">房间内其他人的声音</p>
              </div>
              <div>
                <RangeSlider
                  label="麦克风增益"
                  size="lg"
                  value={options.inputGain}
                  min={0}
                  max={200}
                  onChange={(next) => void setVoiceOptions({ inputGain: next })}
                  startIcon="none"
                  endIcon="none"
                  color="#8b7bff"
                />
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="text-[10.5px] text-[var(--text-faint)]">发给对端之前放大自己的声音，100% 为原始音量</p>
                  <button
                    type="button"
                    className="tap shrink-0 text-[10.5px] font-medium text-[var(--brand)]"
                    onClick={() => void setVoiceOptions({ inputGain: 100 })}
                  >
                    恢复 100%
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-3">
              <Switch
                size="md"
                label="关闭扬声器"
                description="听不到房间里的声音"
                checked={options.deafened}
                onChange={(next) => void setVoiceOptions({ deafened: next })}
              />
            </div>

            <Divider className="my-3.5" />

            <div className="flex items-center gap-2">
              <span className="shrink-0 text-[12px] font-medium text-[var(--text-soft)]">音质</span>
              <GlassTabs
                aria-label="音质"
                size="md"
                value={String(options.bitrate)}
                onValueChange={(next) => {
                  haptic('light')
                  void setVoiceOptions({ bitrate: Number(next) })
                }}
                options={QUALITY}
              />
              <span className="ml-auto text-[10px] text-[var(--text-faint)]">{Math.round(options.bitrate / 1000)} kbps</span>
            </div>
            <p className="mt-2 text-[10.5px] text-[var(--text-faint)]">
              Opus · 已发 {stats.sent} 帧 / 已收 {stats.received} 帧
            </p>

            <GlassButton
              size="lg"
              material="tinted"
              className={`mt-3 w-full ${SOFT_GLASS}`}
              icon={<HugeiconsIcon icon={Speaker01Icon} />}
              onClick={() => void playTestTone()}
            >
              播放测试音
            </GlassButton>
          </Card>
        </Section>

        {/* ── 语音频道 ───────────────────────────────────────────────── */}
        <Section
          title="语音频道"
          meta={`${members.length} 人`}
          action={<Chip tone={voiceOn ? 'good' : 'quiet'}>{voiceOn ? '已连接' : '未连接'}</Chip>}
        >
          <Card className="overflow-hidden">
            {members.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                <HugeiconsIcon icon={Mic01Icon} className="size-6 text-[var(--text-faint)]" />
                <p className="text-[12px] font-medium">还没有加入房间</p>
                <button type="button" className="tap text-[11px] text-[var(--brand)] underline" onClick={() => navigate('lobby')}>
                  去大厅加入房间
                </button>
              </div>
            ) : (
              members.map((m, index) => (
                <div key={m.id}>
                  {index > 0 ? <Divider className="ml-[60px]" /> : null}
                  <ListRow
                    leading={<Avatar initial={m.initial} color={m.color} avatar={m.avatar} size="md" ring={m.voice === 'speaking'} />}
                    title={m.name}
                    detail={
                      <span className="flex items-center gap-1.5">
                        {m.self ? '本机' : <PingBars ping={m.ping || 999} />}
                        {m.voice === 'muted' ? '已静音' : m.voice === 'speaking' ? '说话中' : '在线'}
                      </span>
                    }
                  />
                </div>
              ))
            )}
          </Card>
        </Section>

        {/* ── 语音链路 ───────────────────────────────────────────────── */}
        <Section title="语音链路" meta={`Opus ${Math.round(options.bitrate / 1000)} kbps`}>
          <Card className="p-4">
            <div className="flex items-baseline gap-1.5">
              <span className="text-[26px] leading-none font-semibold">{rtt || '—'}</span>
              <span className="text-[11.5px] text-[var(--text-soft)]">ms 链路 RTT</span>
              <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">
                抖动 {stats.jitterMs} ms · 缓冲 {stats.bufferMs} ms
              </span>
            </div>
            <Sparkline
              data={rttHistory.length > 1 ? rttHistory : [0, 0]}
              color="#34d399"
              height={40}
              className="mt-2"
            />
            <div className="mt-2 grid grid-cols-3 gap-2 border-t border-[var(--hairline)] pt-2.5">
              <Stat label="采样率" value="48 kHz" mono />
              <Stat label="声道" value={options.stereo ? '立体声' : '单声道'} />
              <Stat label="丢包" value={`${loss}%`} mono />
            </div>
          </Card>
        </Section>
      </div>

      {/* ── 设备选单 ─────────────────────────────────────────────────── */}
      <Sheet
        open={deviceSheet !== null}
        onClose={() => setDeviceSheet(null)}
        title={deviceSheet === 'output' ? '输出设备' : '输入设备'}
        description={deviceSheet === 'output' ? '队友的声音从哪出来' : '你的声音从哪进去'}
      >
        <div className="flex flex-col gap-1 pb-1">
          {sheetRows.map((device) => (
            <ListRow
              key={device.id || 'default'}
              title={device.label}
              onClick={() => {
                haptic('light')
                if (deviceSheet === 'output') void setVoiceOptions({ outputDeviceId: device.id })
                else void setVoiceOptions({ inputDeviceId: device.id })
                setDeviceSheet(null)
                toast.success(inSession ? '已切换设备' : '已设为默认设备', { description: device.label })
              }}
              trailing={
                sheetValue === device.id ? (
                  <span className="grid size-6 place-items-center rounded-full bg-[color-mix(in_srgb,var(--brand)_18%,transparent)] text-[var(--brand)]">
                    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" aria-hidden>
                      <path d="M5 12.5 10 17.5 19 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                ) : null
              }
            />
          ))}
          <Divider className="my-1" />
          <ListRow
            title="刷新设备列表"
            onClick={() => {
              haptic('light')
              void refreshDevices()
            }}
          />
          {deviceSheet === 'output' && outputs.length === 0 ? (
            <p className="px-1 py-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              当前浏览器没有列出可切换的输出设备，声音会从系统默认设备播放。
            </p>
          ) : null}
          {deviceSheet === 'input' && inputs.length === 0 ? (
            <p className="px-1 py-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              还没有检测到麦克风，允许麦克风权限后会显示设备名称。
            </p>
          ) : null}
        </div>
      </Sheet>
    </div>
  )
}
