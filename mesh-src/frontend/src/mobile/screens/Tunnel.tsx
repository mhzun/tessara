import {
  Activity01Icon,
  Alert02Icon,
  CheckmarkCircle02Icon,
  Delete02Icon,
  GlobeIcon,
  Link01Icon,
  PlusSignIcon,
  PowerIcon,
  Radar01Icon,
  RefreshIcon,
  Route01Icon,
  ServerIcon,
  Shield01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useState } from 'react'

import { GlassButton, GlassSlideToConfirm, GlassTabs } from '@/components/liquid-glass'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { toast } from '@/components/liquid-glass/glass-toast'

import { CRYPTO_SUITE, directLabel, linkLabel, rttTone, signalingLabel } from '@/app/labels'
import {
  addPort,
  disconnectLink,
  exportDiagnostics,
  measureRelays,
  navigate,
  reconnectLink,
  removePort,
  runDiagnostics,
  setRelayPreference,
  toggleEngineTunnel,
} from '@/core/actions'
import type { RelayPreference } from '@/core/signaling'
import { configured, endpointAddress, type EndpointId } from '@/core/endpoints'
import { initialOf } from '@/core/profile'
import { app, type SessionSnapshot } from '@/core/state'
import { useStore } from '@/core/store'
import { useInputValue } from '@/core/useInputValue'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/device'

import { Sheet } from '../app/Sheet'
import {
  Avatar,
  Card,
  Chip,
  Divider,
  Eyebrow,
  ListRow,
  PingBars,
  Section,
  SOFT_GLASS,
  Sparkline,
  Stat,
  StatusDot,
} from '../app/ui'

const ENDPOINT_IDS: EndpointId[] = ['self', 'cf']
const ENDPOINT_NAME: Record<EndpointId, string> = { self: '自建', cf: 'Cloudflare' }
const RELAY_LABEL: Record<RelayPreference, string> = { auto: '自动', cf: 'Cloudflare', self: '自建' }
const RELAY_COPY: Record<RelayPreference, string> = {
  auto: '先用自建后端，不可达时切到 Cloudflare；WebSocket 都不通时退到 HTTP 轮询。',
  cf: '只用 Cloudflare Worker 中继。全球节点，跨地区通常更稳。',
  self: '只用自建后端中继。适合 Worker 被挡或想全程走自己的服务器。',
}
/** 「连接方式」：对应中继偏好，在房间里切换会立即重连；没配置的 Worker 不出现在选项里。 */
const RELAY_OPTIONS = (['auto', 'cf', 'self'] as RelayPreference[])
  .filter((value) => value === 'auto' || value === 'self' || configured(value))
  .map((value) => ({ value, label: RELAY_LABEL[value], copy: RELAY_COPY[value] }))

/** 对端地址只允许本机回环地址。 */
const TARGET_PATTERN = /^(localhost|127(\.\d{1,3}){3}|\[::1\]):(\d{1,5})$/i

/** 链路步骤的四态：已完成 / 进行中 / 失败 / 等待。 */
type StepState = 'done' | 'active' | 'failed' | 'pending'

type Status = 'none' | 'joining' | 'connecting' | 'waiting' | 'connected' | 'disconnected' | 'error'

interface StatusCopy {
  title: string
  chip: string
  tone: 'quiet' | 'good' | 'warn' | 'bad'
  /** 状态图标的底色。 */
  wash: string
  /** 状态图标的颜色。 */
  ink: string
}

const STATUS_COPY: Record<Status, StatusCopy> = {
  none: { title: '还没有加入房间', chip: '未连接', tone: 'quiet', wash: 'color-mix(in srgb, var(--text-strong) 8%, transparent)', ink: 'text-[var(--text-faint)]' },
  joining: { title: '连接中', chip: '连接中', tone: 'warn', wash: 'color-mix(in srgb, #fbbf24 18%, transparent)', ink: 'text-amber-400' },
  connecting: { title: '连接中', chip: '连接中', tone: 'warn', wash: 'color-mix(in srgb, #fbbf24 18%, transparent)', ink: 'text-amber-400' },
  waiting: { title: '等待对端加入', chip: '等待对端', tone: 'warn', wash: 'color-mix(in srgb, #fbbf24 18%, transparent)', ink: 'text-amber-400' },
  connected: { title: '已连接', chip: '已连接', tone: 'good', wash: 'color-mix(in srgb, #34d399 18%, transparent)', ink: 'text-emerald-400' },
  disconnected: { title: '已断开', chip: '已断开', tone: 'quiet', wash: 'color-mix(in srgb, #f87171 16%, transparent)', ink: 'text-rose-400' },
  error: { title: '连接失败', chip: '链路失败', tone: 'bad', wash: 'color-mix(in srgb, #f87171 16%, transparent)', ink: 'text-rose-400' },
}

/** 还没有会话时的空吞吐：保持同一个引用，免得选择器每次都算出新对象。 */
const NO_THROUGHPUT: { up: number[]; down: number[] } = { up: [], down: [] }

/** 中继端点最近一次实测延迟：0 表示还没测过，-1 表示不可达。 */
const latencyText = (value: number): string => (value > 0 ? `${value} ms` : value < 0 ? '不可达' : '未测速')

function voiceLoss(session: SessionSnapshot | null): string {
  if (!session || session.voice.state !== 'on') return '—'
  const { received, lost } = session.voice.stats
  const total = received + lost
  return total > 0 ? `${((lost / total) * 100).toFixed(1)}%` : '0.0%'
}

export function Tunnel() {
  const [running, setRunning] = useState(false)
  const [measuring, setMeasuring] = useState(false)
  const [nodeOpen, setNodeOpen] = useState(false)
  const [portOpen, setPortOpen] = useState(false)
  const [logOpen, setLogOpen] = useState(false)
  const [local, setLocal, localRef] = useInputValue('')
  const [target, setTarget, targetRef] = useInputValue('127.0.0.1:7777')
  const [note, setNote, noteRef] = useInputValue('')
  const [proto, setProto] = useState<'TCP' | 'UDP'>('UDP')

  const session = useStore(app, (state) => state.session)
  const ports = useStore(app, (state) => state.prefs.ports)
  const preference = useStore(app, (state) => state.prefs.relay)
  const timeline = useStore(app, (state) => state.timeline)
  const relayLatency = useStore(app, (state) => state.relayLatency)
  const meters = useStore(app, (state) => state.meters)
  const desktopAvailable = useStore(app, (state) => state.desktop.available)

  const connected = session !== null && session.link.phase === 'ready'
  const linkError = session?.link.error || session?.linkError || ''
  /** 没有会话，或者用户手动断开了链路：这时没有任何步骤在跑。 */
  const idle = !session || session.disconnected
  const throughput = session?.throughput ?? NO_THROUGHPUT

  /** 已经连上服务器、房间里还没有对端：这不是失败，停在等待。 */
  const waiting = session !== null && !session.disconnected && session.link.phase !== 'ready' && !session.linkError && session.peers.length < 2
  const status: Status = !session
    ? 'none'
    : waiting
      ? 'waiting'
      : session.joining
        ? 'joining'
        : session.link.phase === 'ready'
          ? 'connected'
          : session.disconnected
            ? 'disconnected'
            : session.link.phase === 'error' || session.linkError
              ? 'error'
              : 'connecting'
  const copy = STATUS_COPY[status]

  /** 当前生效的端点：房间里按链路实际连上的那个算，「自动」在进房间之前按自建优先。 */
  const activeEndpoint: EndpointId = session?.link.relay ?? 'self'
  const endpointDetail =
    preference === 'auto'
      ? `自动：自建优先${session ? `（当前 ${ENDPOINT_NAME[activeEndpoint]}）` : '，不可达时切到 Cloudflare'}`
      : `${ENDPOINT_NAME[activeEndpoint]} · ${endpointAddress(activeEndpoint)}`

  const nodeList: { id: EndpointId; label: string; address: string; latency: number }[] = ENDPOINT_IDS.filter(configured).map((id) => ({
    id,
    label: ENDPOINT_NAME[id],
    address: endpointAddress(id),
    latency: relayLatency[id],
  }))

  /** 链路建立过程：每一步的完成 / 进行中 / 失败都来自 session.link 的真实字段。 */
  const steps: { title: string; detail: string; state: StepState }[] = [
    {
      title: '连接信令',
      detail: session ? `${signalingLabel(session.link.signaling)} · ${session.link.signalingConnected ? '已连接' : '未连接'}` : '进入房间后开始',
      state: idle ? 'pending' : session.link.signalingConnected ? 'done' : status === 'error' ? 'failed' : 'active',
    },
    {
      title: '交换公钥',
      detail: session?.link.remotePeerId ? `对端 ${session.remoteProfile?.name || session.link.remotePeerId}` : '等待对端',
      state: idle ? 'pending' : session.link.remotePeerId ? 'done' : status === 'error' ? 'failed' : 'active',
    },
    {
      title: '派生密钥',
      detail: session?.link.e2ee ? 'AES-256-GCM' : '等待密钥协商',
      state: idle ? 'pending' : session.link.e2ee ? 'done' : status === 'error' ? 'failed' : 'active',
    },
    {
      title: '链路就绪',
      detail: connected && session ? linkLabel(session.link) : status === 'error' ? linkError || '建立失败' : '等待中继',
      state: idle ? 'pending' : connected ? 'done' : status === 'error' ? 'failed' : 'active',
    },
    {
      title: '直连通道',
      detail: idle
        ? '同一局域网内自动建立'
        : session.link.direct.state === 'open'
          ? directLabel(session.link.direct)
          : session.link.direct.state === 'connecting'
            ? '正在协商'
            : session.link.direct.state === 'failed'
              ? '不可用，继续走中继'
              : '同一局域网内自动建立',
      state: idle
        ? 'pending'
        : session.link.direct.state === 'open'
          ? 'done'
          : session.link.direct.state === 'connecting'
            ? 'active'
            : session.link.direct.state === 'failed'
              ? 'failed'
              : 'pending',
    },
  ]

  const diagnose = async () => {
    if (running) return
    haptic('light')
    setRunning(true)
    await runDiagnostics()
    setRunning(false)
  }

  const retest = async () => {
    if (measuring) return
    haptic('light')
    setMeasuring(true)
    const result = await measureRelays()
    setMeasuring(false)
    haptic('success')
    toast.success('测速完成', { description: `Cloudflare ${latencyText(result.cf)} · 自建 ${latencyText(result.self)}` })
  }

  const submitPort = async () => {
    const value = Number(localRef.current)
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      haptic('warning')
      toast.error('端口无效', { description: '请输入 1–65535 之间的整数' })
      return
    }
    const address = targetRef.current.trim()
    const match = TARGET_PATTERN.exec(address)
    const targetPort = match ? Number(match[3]) : 0
    if (!match || targetPort < 1 || targetPort > 65535) {
      haptic('warning')
      toast.error('对端地址无效', { description: '只允许本机回环地址，例如 127.0.0.1:7777 或 localhost:7777' })
      return
    }
    const ok = await addPort({ local: value, proto, target: address, note: noteRef.current.trim() || '手动添加' })
    if (!ok) return
    haptic('success')
    setLocal('')
    setTarget('127.0.0.1:7777')
    setNote('')
    setProto('UDP')
    setPortOpen(false)
  }

  return (
    <div className="page px-4 md:px-6">
      <div className="flex flex-col gap-5 pt-1 pb-[var(--page-bottom)] md:grid md:grid-cols-2 md:items-start md:gap-5">
        {/* ── 隧道状态 ───────────────────────────────────────────────── */}
        <Card className="p-4 md:col-span-2">
          <div className="flex items-center justify-between">
            <Eyebrow>隧道状态</Eyebrow>
            <Chip tone={status === 'connected' && session ? (session.link.path === 'P2P' ? 'good' : 'quiet') : copy.tone}>
              {status === 'connected' && session ? linkLabel(session.link) : copy.chip}
            </Chip>
          </div>

          <div className="mt-2 flex items-center gap-2.5">
            <span className="grid size-10 place-items-center rounded-full" style={{ background: copy.wash }}>
              <HugeiconsIcon icon={status === 'connected' ? Link01Icon : PowerIcon} className={cn('size-5', copy.ink)} />
            </span>
            <div className="min-w-0">
              <h1 className="text-[22px] leading-none font-semibold tracking-tight text-[var(--text-strong)]">{copy.title}</h1>
              <p className="mt-1 text-[11.5px] text-[var(--text-faint)]">
                {!session
                  ? '进入房间后才会建立链路'
                  : status === 'connected'
                    ? `${session.room.name} · ${linkLabel(session.link)}`
                    : status === 'waiting'
                      ? `已加入「${session.room.name}」，等对端输入房间码`
                      : status === 'joining' || status === 'connecting'
                        ? `正在连接「${session.room.name}」`
                      : status === 'error'
                        ? `链路建立失败：${linkError || '未知原因'}`
                        : '房间仍保留，语音与端口转发已停止'}
              </p>
            </div>
            {status === 'connected' && session && session.rtt > 0 ? (
              <span className="ml-auto flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-1 text-[10.5px] font-medium text-emerald-500 dark:text-emerald-400">
                <StatusDot tone={rttTone(session.rtt)} pulse />
                {session.rtt} ms
              </span>
            ) : null}
          </div>

          <p className="mt-3 text-[11.5px] leading-relaxed text-[var(--text-soft)]">
            {!session
              ? '进入房间后才会建立链路。在大厅输入房间码，或者自己创建一个房间。'
              : status === 'connected'
                ? session.link.direct.state === 'open'
                  ? '端到端加密的直连已建立：语音、聊天与端口转发在两台设备之间直接传输，不经过中继。'
                  : '端到端加密的链路已就绪，房间内的两台设备可以互发语音、聊天与端口转发流量。同一局域网内的两台设备会自动切到直连。'
                : status === 'error'
                  ? `链路建立失败：${linkError || '未知原因'}`
                  : status === 'waiting'
                    ? '已经连上服务器，房间里还没有对端。对端输入房间码加入后会自动完成密钥协商，语音与端口转发随即可用。两台设备要选同一种连接方式，否则互相看不到。'
                    : status === 'joining' || status === 'connecting'
                      ? '正在建立信令、中继与端到端密钥，链路就绪后语音与端口转发会自动恢复。'
                      : '链路已关闭，语音与端口转发都已停止。重新连接后自动恢复。'}
          </p>

          {session?.remoteProfile ? (
            <div className="mt-3 flex items-center gap-2.5 border-t border-[var(--hairline)] pt-3">
              <Avatar
                initial={initialOf(session.remoteProfile.name)}
                color={session.remoteProfile.color}
                avatar={session.remoteProfile.avatar}
                size="md"
                ring
              />
              <div className="min-w-0">
                <p className="truncate text-[13.5px] font-medium text-[var(--text-strong)]">{session.remoteProfile.name}</p>
                <p className="truncate text-[10.5px] text-[var(--text-faint)]">对端 · {session.remoteProfile.device || '未知设备'}</p>
              </div>
            </div>
          ) : null}

          {session ? (
            <div className="mt-3.5 grid grid-cols-2 gap-3 border-t border-[var(--hairline)] pt-3">
              <Stat label="公开房间号" value={session.publicRoomId} mono />
              <Stat label="链路" value={connected ? linkLabel(session.link) : '未建立'} />
              <Stat label="信令" value={connected ? signalingLabel(session.link.signaling) : '—'} />
              <Stat label="RTT" value={connected ? `${session.rtt} ms` : '—'} mono />
            </div>
          ) : null}

          {connected && session && session.link.path !== 'P2P' && session.link.hop.local > 0 ? (
            <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              链路 RTT = 本机到中继 {session.link.hop.local} ms + 对端到中继{' '}
              {session.link.hop.remote > 0 ? `${session.link.hop.remote} ms` : '（测速中）'} + 中继转发；测速只算了第一段。
            </p>
          ) : null}

          <div className="mt-4">
            {!session ? (
              <GlassButton size="lg" material="tinted" className="w-full bg-[#5b6cff] text-white" onClick={() => navigate('lobby')}>
                去大厅
              </GlassButton>
            ) : connected ? (
              <GlassSlideToConfirm
                size="lg"
                className="md:max-w-[440px]"
                pendingLabel="正在断开"
                successLabel="已断开"
                resetAfter={2200}
                onConfirm={async () => {
                  await disconnectLink()
                }}
              >
                滑动断开隧道
              </GlassSlideToConfirm>
            ) : (
              <div className="flex flex-col gap-2">
                <GlassButton
                  size="lg"
                  material="tinted"
                  className="w-full bg-[#5b6cff] text-white"
                  icon={<HugeiconsIcon icon={PowerIcon} />}
                  onClick={() => void reconnectLink()}
                  disabled={session.joining}
                >
                  {session.joining ? '正在连接' : '重新连接隧道'}
                </GlassButton>
                <p className="text-center text-[10.5px] text-[var(--text-faint)]">
                  {session.disconnected ? '房间仍保留，语音与端口转发已停止' : session.joining ? '正在建立链路' : '链路尚未建立'}
                </p>
              </div>
            )}
          </div>

          {session ? (
            <div className="mt-4 border-t border-[var(--hairline)] pt-3">
              <Switch
                size="md"
                label="对端引擎的端口转发"
                description={
                  session.engineTunnel.supported
                    ? session.engineTunnel.detail || '经加密控制帧让对端的原生引擎启停它的本地监听'
                    : '对端是浏览器，没有可启停的本地转发'
                }
                checked={session.engineTunnel.on}
                disabled={!session.engineTunnel.supported || !connected}
                onChange={() => void toggleEngineTunnel()}
              />
            </div>
          ) : null}
        </Card>

        {/* ── 连接方式与中继端点 ─────────────────────────────────────── */}
        <Section title="连接方式" meta="在房间里切换会立即重连">
          <Card className="p-4">
            <GlassTabs
              aria-label="连接模式"
              size="lg"
              className="w-full"
              value={preference}
              onValueChange={(next) => {
                haptic('light')
                setRelayPreference(next as RelayPreference)
              }}
              options={RELAY_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
            />
            <p className="mt-2.5 text-[11.5px] leading-relaxed text-[var(--text-soft)]">{RELAY_COPY[preference] ?? RELAY_COPY.auto}</p>

            <Divider className="my-3" />

            <ListRow
              dense
              leading={<HugeiconsIcon icon={GlobeIcon} className="size-[18px] text-[var(--text-faint)]" />}
              title="中继端点"
              detail={endpointDetail}
              trailing={<span className="font-mono text-[12px] text-[var(--text-soft)]">{latencyText(relayLatency[activeEndpoint])}</span>}
              chevron
              onClick={() => setNodeOpen(true)}
            />

            <div className="mt-2 flex items-center gap-2">
              <GlassButton
                size="md"
                material="tinted"
                className={`flex-1 ${SOFT_GLASS}`}
                icon={<HugeiconsIcon icon={Activity01Icon} />}
                onClick={() => navigate('voice')}
              >
                语音通道
              </GlassButton>
              <GlassButton
                size="md"
                material="tinted"
                className={`flex-1 ${SOFT_GLASS}`}
                icon={<HugeiconsIcon icon={Radar01Icon} className={running ? 'animate-pulse' : undefined} />}
                onClick={() => void diagnose()}
                disabled={running || !session}
              >
                {running ? '诊断中' : '运行诊断'}
              </GlassButton>
            </div>
          </Card>
        </Section>

        {/* ── 链路建立过程 ───────────────────────────────────────────── */}
        <Section title="链路建立过程" meta="信令 → 密钥 → 通道">
          <Card className="p-4">
            <div className="strip -mx-0 gap-0 px-0">
              {steps.map((step, index, all) => (
                <div key={step.title} className="flex min-w-0 flex-1 items-start gap-1.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-center gap-1">
                      <span
                        className={cn(
                          'grid size-5 shrink-0 place-items-center rounded-full',
                          step.state === 'done'
                            ? 'bg-emerald-500/16 text-emerald-400'
                            : step.state === 'failed'
                              ? 'bg-rose-500/16 text-rose-400'
                              : step.state === 'active'
                                ? 'bg-[color-mix(in_srgb,var(--brand)_16%,transparent)] text-[var(--brand)]'
                                : 'bg-[color-mix(in_srgb,var(--text-strong)_8%,transparent)] text-[var(--text-faint)]',
                        )}
                      >
                        <HugeiconsIcon
                          icon={step.state === 'done' ? CheckmarkCircle02Icon : step.state === 'failed' ? Alert02Icon : Route01Icon}
                          className={cn('size-3', step.state === 'active' && 'animate-pulse')}
                        />
                      </span>
                      {index < all.length - 1 ? (
                        <span className={cn('h-px flex-1', step.state === 'done' ? 'bg-emerald-500/30' : 'bg-[var(--hairline)]')} />
                      ) : null}
                    </div>
                    <p className="truncate text-[10.5px] font-medium text-[var(--text-soft)]">{step.title}</p>
                    <p className="truncate text-[9.5px] text-[var(--text-faint)]">{step.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </Section>

        {/* ── 端口映射 ───────────────────────────────────────────────── */}
        <Section
          title="端口映射"
          meta={desktopAvailable ? `${ports.length} 条` : `${ports.length} 条 · 仅桌面端生效`}
          action={
            <button
              type="button"
              onClick={() => setPortOpen(true)}
              className="tap flex h-8 items-center gap-1 rounded-full border border-[var(--panel-border)] px-2.5 text-[11.5px] font-medium text-[var(--text-soft)]"
            >
              <HugeiconsIcon icon={PlusSignIcon} className="size-3.5" />
              添加
            </button>
          }
        >
          <Card className="overflow-hidden">
            {ports.length === 0 ? (
              <p className="px-4 py-8 text-center text-[11.5px] text-[var(--text-faint)]">还没有端口映射</p>
            ) : (
              ports.map((port, index) => (
                <div key={port.id}>
                  {index > 0 ? <Divider className="ml-4" /> : null}
                  <div className="flex min-h-[56px] items-center gap-2 px-4 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-[12.5px] text-[var(--text-strong)]">
                        {port.local}
                        <span className="ml-1.5 text-[10px] text-[var(--text-faint)]">{port.proto}</span>
                      </p>
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-faint)]">
                        → {port.target} · {port.note}
                      </p>
                      {port.error ? (
                        <p className="mt-0.5 truncate text-[10.5px] text-rose-500 dark:text-rose-400">{port.error}</p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      aria-label={`删除 ${port.local} 端口映射`}
                      onClick={() => {
                        haptic('warning')
                        void removePort(port.id)
                      }}
                      className="tap grid size-9 place-items-center rounded-full text-[var(--text-faint)]"
                    >
                      <HugeiconsIcon icon={Delete02Icon} className="size-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </Card>
          <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            {desktopAvailable
              ? '链路就绪时会自动打开这些端口，链路断开时关闭。'
              : '仅桌面端生效：浏览器不能监听本机端口，映射会保存下来，在桌面端打开时才真正转发。'}
          </p>
        </Section>

        {/* ── 实时吞吐 ───────────────────────────────────────────────── */}
        <Section title="实时吞吐" meta={connected ? '传输中' : '已停止'}>
          <Card>
            <div className="px-4 pt-3">
              <div className="flex items-end justify-between">
                <div>
                  <p className="text-[10px] text-[var(--text-faint)]">下行</p>
                  <p className="text-[20px] leading-none font-semibold">
                    {meters.down}
                    <span className="ml-1 text-[10px] font-medium text-[var(--text-faint)]">kbps</span>
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] text-[var(--text-faint)]">上行</p>
                  <p className="text-[20px] leading-none font-semibold">
                    {meters.up}
                    <span className="ml-1 text-[10px] font-medium text-[var(--text-faint)]">kbps</span>
                  </p>
                </div>
              </div>
              <div className="mt-2">
                <Sparkline data={throughput.down.length > 1 ? throughput.down : [0, 0]} color="#22d3ee" height={48} />
                <Sparkline data={throughput.up.length > 1 ? throughput.up : [0, 0]} color="#8b7bff" height={32} fill={false} />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 border-t border-[var(--hairline)] px-4 py-3 text-center">
              <Stat label="RTT" value={connected && session ? session.rtt : '—'} unit={connected && session ? 'ms' : undefined} mono />
              <Stat
                label="语音抖动"
                value={session?.voice.state === 'on' ? session.voice.stats.jitterMs : '—'}
                unit={session?.voice.state === 'on' ? 'ms' : undefined}
                mono
              />
              <Stat label="语音丢包" value={voiceLoss(session)} mono />
            </div>
          </Card>
        </Section>

        {/* ── 诊断日志 ───────────────────────────────────────────────── */}
        <Section
          title="诊断日志"
          meta={`${timeline.length} 条`}
          action={
            <button
              type="button"
              onClick={() => void diagnose()}
              disabled={running || !session}
              className="tap flex h-8 items-center gap-1 rounded-full border border-[var(--panel-border)] px-2.5 text-[11.5px] font-medium text-[var(--text-soft)] disabled:opacity-50"
            >
              <HugeiconsIcon icon={RefreshIcon} className={cn('size-3.5', running && 'animate-spin')} />
              {running ? '运行中' : '重新诊断'}
            </button>
          }
        >
          <Card className="px-4 py-1">
            {timeline.length === 0 ? (
              <p className="py-8 text-center text-[11.5px] text-[var(--text-faint)]">
                点「运行诊断」逐项检查后端、信令、中继、加密、语音与端口映射
              </p>
            ) : (
              <>
                {timeline.slice(-4).map((event, index, list) => (
                  <div key={event.id}>
                    {index > 0 ? <Divider /> : null}
                    <div className="flex gap-2.5 py-2.5">
                      <span className="mt-1.5">
                        <StatusDot tone={event.tone === 'ok' ? 'good' : event.tone === 'warn' ? 'warn' : 'bad'} />
                      </span>
                      <div className="min-w-0">
                        <p className="font-mono text-[9.5px] text-[var(--text-faint)]">{event.time}</p>
                        <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--text-soft)]">{event.text}</p>
                      </div>
                    </div>
                    {index === list.length - 1 ? <div className="h-1" /> : null}
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setLogOpen(true)}
                  className="tap flex w-full items-center justify-center gap-1 border-t border-[var(--hairline)] py-3 text-[11.5px] font-medium text-[var(--brand)]"
                >
                  查看全部 {timeline.length} 条
                </button>
              </>
            )}
          </Card>
        </Section>

        {/* ── 常见问题 ───────────────────────────────────────────────── */}
        <Section title="常见问题">
          <Card className="px-4 py-1">
            {[
              {
                icon: <HugeiconsIcon icon={Alert02Icon} />,
                title: '局域网直连',
                detail:
                  '两台设备在同一个局域网时，链路会自动切到局域网直连，流量不出路由器。跨网段、开了 AP 隔离或防火墙拦了浏览器的 UDP 时只能走中继。',
              },
              {
                icon: <HugeiconsIcon icon={ServerIcon} />,
                title: '游戏里看不到房间',
                detail: '这不是虚拟网卡：需要把游戏指向本机的映射端口，或让对端连你映射出去的端口。局域网广播发现不会跨过隧道。',
              },
              {
                icon: <HugeiconsIcon icon={Shield01Icon} />,
                title: '流量是否加密',
                detail: `设备之间用 ${CRYPTO_SUITE} 端到端加密；中继节点只转发密文，不记录内容。房间码的后半段从不发给中继。`,
              },
            ].map((item, index) => (
              <div key={item.title}>
                {index > 0 ? <Divider /> : null}
                <div className="flex gap-2.5 py-3">
                  <span className="mt-0.5 text-[var(--text-faint)] [&_svg]:size-4">{item.icon}</span>
                  <div className="min-w-0">
                    <p className="text-[12px] font-medium">{item.title}</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-faint)]">{item.detail}</p>
                  </div>
                </div>
              </div>
            ))}
          </Card>
        </Section>
      </div>

      {/* ── 中继端点 ─────────────────────────────────────────────────── */}
      <Sheet
        open={nodeOpen}
        onClose={() => setNodeOpen(false)}
        title="中继端点"
        description="延迟是这台设备到端点的实测值；在房间里切换会立即重连"
        size="tall"
        footer={
          <GlassButton
            size="lg"
            className="w-full"
            icon={<HugeiconsIcon icon={Radar01Icon} className={measuring ? 'animate-pulse' : undefined} />}
            onClick={() => void retest()}
            disabled={measuring}
          >
            {measuring ? '正在测速' : '重新测速'}
          </GlassButton>
        }
      >
        <div className="flex flex-col gap-1 pb-1">
          {nodeList.map((endpoint) => (
            <ListRow
              key={endpoint.id}
              title={
                <span className="flex items-center gap-1.5">
                  {endpoint.label}
                  {preference === endpoint.id ? <Chip tone="brand">只用它</Chip> : null}
                  {preference === 'auto' && endpoint.id === 'self' ? <Chip tone="quiet">优先</Chip> : null}
                </span>
              }
              detail={endpoint.address}
              trailing={
                <span className="flex items-center gap-1.5">
                  {endpoint.latency > 0 ? <PingBars ping={endpoint.latency} /> : null}
                  <span className="w-14 text-right font-mono text-[11.5px] text-[var(--text-soft)]">{latencyText(endpoint.latency)}</span>
                </span>
              }
              onClick={() => {
                haptic('light')
                setRelayPreference(endpoint.id)
                setNodeOpen(false)
              }}
              className={preference === endpoint.id ? 'bg-[color-mix(in_srgb,var(--brand)_10%,transparent)]' : undefined}
            />
          ))}
          <p className="px-3 pt-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            只有一个中继端点会真正被用到：在这里选一个就是只用它；「自动」则先用自建，不可达时切到 Cloudflare。
          </p>
        </div>
      </Sheet>

      {/* ── 添加端口映射 ─────────────────────────────────────────────── */}
      <Sheet
        open={portOpen}
        onClose={() => setPortOpen(false)}
        title="添加端口映射"
        description="在本机监听一个端口，把流量经加密链路转发到对端机器上的服务"
        footer={
          <div className="flex gap-2">
            <GlassButton size="lg" className="flex-1" onClick={() => setPortOpen(false)}>
              取消
            </GlassButton>
            <GlassButton size="lg" material="tinted" className="flex-1 bg-[#5b6cff] text-white" onClick={() => void submitPort()}>
              添加
            </GlassButton>
          </div>
        }
      >
        <div className="flex flex-col gap-3 pb-2">
          <label className="flex flex-col gap-1.5">
            <span className="px-1 text-[12px] font-medium text-[var(--text-soft)]">本地端口</span>
            <GlassInput
              size="lg"
              aria-label="本地端口"
              placeholder="27015"
              inputMode="numeric"
              value={local}
              onValueChange={(next) => setLocal(next.replace(/\D/g, '').slice(0, 5))}
              className="w-full"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="px-1 text-[12px] font-medium text-[var(--text-soft)]">协议</span>
            <GlassTabs
              aria-label="协议"
              size="lg"
              className="w-full"
              value={proto}
              onValueChange={(next) => setProto(next as 'TCP' | 'UDP')}
              options={[
                { value: 'UDP', label: 'UDP' },
                { value: 'TCP', label: 'TCP' },
              ]}
            />
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="px-1 text-[12px] font-medium text-[var(--text-soft)]">对端地址</span>
            <GlassInput
              size="lg"
              aria-label="对端地址"
              placeholder="127.0.0.1:7777"
              value={target}
              onValueChange={setTarget}
              className="w-full"
              inputClassName="font-mono"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="px-1 text-[12px] font-medium text-[var(--text-soft)]">备注</span>
            <GlassInput
              size="lg"
              aria-label="备注"
              placeholder="泰拉瑞亚"
              value={note}
              onValueChange={(next) => setNote(next.slice(0, 24))}
              className="w-full"
            />
          </label>
          <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            对端地址只允许本机回环地址（127.0.0.1 / localhost）。
            {desktopAvailable ? '' : '仅桌面端生效：浏览器不能监听本机端口。'}
          </p>
        </div>
      </Sheet>

      {/* ── 全部诊断日志 ─────────────────────────────────────────────── */}
      <Sheet
        open={logOpen}
        onClose={() => setLogOpen(false)}
        title="诊断日志"
        description="本次会话里跑过的诊断结果"
        size="tall"
        footer={
          <GlassButton size="lg" className="w-full" onClick={() => void exportDiagnostics()}>
            导出诊断包
          </GlassButton>
        }
      >
        {timeline.length === 0 ? (
          <p className="py-10 text-center text-[11.5px] text-[var(--text-faint)]">还没有诊断记录</p>
        ) : (
          <ol className="flex flex-col pb-2">
            {timeline.map((event, index) => (
              <li key={event.id} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <span className="mt-1.5">
                    <StatusDot tone={event.tone === 'ok' ? 'good' : event.tone === 'warn' ? 'warn' : 'bad'} />
                  </span>
                  {index < timeline.length - 1 ? <span className="my-0.5 w-px flex-1 bg-[var(--hairline)]" /> : null}
                </div>
                <div className="min-w-0 pb-2.5">
                  <p className="font-mono text-[9.5px] text-[var(--text-faint)]">{event.time}</p>
                  <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--text-soft)]">{event.text}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Sheet>
    </div>
  )
}
