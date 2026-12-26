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

import { GlassActionButton, GlassButton, GlassCard, GlassSlideToConfirm, GlassTabs } from '@/components/liquid-glass'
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
import { Switch } from '@/components/liquid-glass/controls/Switch'

import {
  addPort,
  disconnectLink,
  measureRelays,
  navigate,
  reconnectLink,
  removePort,
  runDiagnostics,
  setRelayPreference,
  toggleEngineTunnel,
} from '@/core/actions'
import { configured, endpointAddress, type EndpointId } from '@/core/endpoints'
import { initialOf } from '@/core/profile'
import type { RelayPreference } from '@/core/signaling'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { useInputValue } from '@/core/useInputValue'
import { CRYPTO_SUITE, directLabel, linkLabel, signalingLabel } from '../app/labels'
import { Avatar, Chip, Divider, Eyebrow, Panel, PanelHead, Sparkline, StatusDot } from '../app/ui'

const ENDPOINT_IDS: EndpointId[] = ['self', 'cf']
const ENDPOINT_NAME: Record<EndpointId, string> = { self: '自建后端', cf: 'Cloudflare Worker' }
const RELAY_LABEL: Record<RelayPreference, string> = { auto: '自动', cf: 'Cloudflare', self: '自建' }
const RELAY_COPY: Record<RelayPreference, string> = {
  auto: '先用自建后端，不可达时切到 Cloudflare；WebSocket 都不通时退到 HTTP 轮询。',
  cf: '只用 Cloudflare Worker 中继。全球节点，跨地区通常更稳。',
  self: '只用自建后端中继。适合 Worker 被挡或想全程走自己的服务器。',
}
/** 没配置的 Worker 不出现在选项里。 */
const RELAY_OPTIONS = (['auto', 'cf', 'self'] as RelayPreference[])
  .filter((value) => value === 'auto' || value === 'self' || configured(value))
  .map((value) => ({ value, label: RELAY_LABEL[value], copy: RELAY_COPY[value] }))

const TARGET_PATTERN = /^(localhost|127(\.\d{1,3}){3}|\[::1\]):(\d{1,5})$/i

export function Tunnel() {
  const [running, setRunning] = useState(false)
  const [portOpen, setPortOpen] = useState(false)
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
  const throughput = useStore(app, (state) => state.session?.throughput ?? { up: [], down: [] })
  const desktopAvailable = useStore(app, (state) => state.desktop.available)

  const connected = session?.link.phase === 'ready'
  /** 房间里实际连上的那个端点（「自动」时用它显示）。 */
  const activeEndpoint: EndpointId = session?.link.relay ?? 'self'

  const diagnose = async () => {
    setRunning(true)
    await runDiagnostics()
    setRunning(false)
  }

  const submitPort = async () => {
    const value = Number(localRef.current)
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      toast.error('端口无效', { description: '请输入 1–65535 之间的整数' })
      return
    }
    const address = targetRef.current.trim()
    const match = TARGET_PATTERN.exec(address)
    const targetPort = match ? Number(match[3]) : 0
    if (!match || targetPort < 1 || targetPort > 65535) {
      toast.error('对端地址无效', { description: '只允许本机回环地址，例如 127.0.0.1:7777 或 localhost:7777' })
      return
    }
    const ok = await addPort({ local: value, proto, target: address, note: noteRef.current.trim() || '手动添加' })
    if (ok) {
      setLocal('')
      setTarget('127.0.0.1:7777')
      setNote('')
      setProto('UDP')
      setPortOpen(false)
    }
  }

  const retest = async () => {
    const result = await measureRelays()
    const text = (value: number) => (value < 0 ? '不可达' : `${value} ms`)
    toast.success('测速完成', { description: `Cloudflare ${text(result.cf)} · 自建 ${text(result.self)}` })
  }

  return (
    <div className="grid min-h-0 min-w-[1024px] flex-1 grid-cols-[minmax(0,1fr)_336px] gap-3 px-3 pt-4 pb-3">
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1 [&>*]:shrink-0">
        {/* ── 状态 ─────────────────────────────────────────────────── */}
        <Panel>
          <div className="p-5">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <Eyebrow>隧道状态</Eyebrow>
                <div className="mt-1.5 flex items-center gap-2.5">
                  <span
                    className="grid size-8 place-items-center rounded-full"
                    style={{ background: connected ? 'color-mix(in srgb, #34d399 18%, transparent)' : 'color-mix(in srgb, #f87171 16%, transparent)' }}
                  >
                    <HugeiconsIcon icon={connected ? Link01Icon : PowerIcon} className={connected ? 'size-4 text-emerald-400' : 'size-4 text-rose-400'} />
                  </span>
                  <h1 className="text-[22px] leading-none font-semibold tracking-tight text-[var(--text-strong)]">
                    {!session ? '未加入房间' : connected ? '已连接' : session.joining ? '连接中' : '已断开'}
                  </h1>
                  {connected && session ? <Chip tone={session.link.path === 'P2P' ? 'good' : 'quiet'}>{linkLabel(session.link)}</Chip> : null}
                  {connected && session && (session.link.direct.state === 'connecting' || session.link.direct.state === 'failed') ? (
                    <Chip tone="quiet">{directLabel(session.link.direct)}</Chip>
                  ) : null}
                  {connected && session ? <Chip tone="quiet">{signalingLabel(session.link.signaling)}</Chip> : null}
                </div>
                <p className="mt-2 max-w-[520px] text-[11.5px] leading-relaxed text-[var(--text-soft)]">
                  {!session
                    ? '进入房间后才会建立链路。在大厅输入房间码，或者自己创建一个房间。'
                    : connected
                      ? session.link.direct.state === 'open'
                        ? '端到端加密的直连已建立：语音、聊天与端口转发在两台设备之间直接传输，不经过中继。'
                        : '端到端加密的链路已就绪，房间内的两台设备可以互发语音、聊天与端口转发流量。同一局域网内的两台设备会自动切到直连。'
                      : session.link.error || session.linkError
                        ? `链路建立失败：${session.link.error || session.linkError}`
                        : '链路已关闭，语音与端口转发都已停止。重新连接后自动恢复。'}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <GlassButton size="md" icon={<HugeiconsIcon icon={Radar01Icon} />} onClick={() => void diagnose()} disabled={running || !session}>
                  {running ? '诊断中' : '运行诊断'}
                </GlassButton>
                <GlassButton size="md" onClick={() => navigate('voice')} icon={<HugeiconsIcon icon={Activity01Icon} />}>
                  语音通道
                </GlassButton>
              </div>
            </div>

            {session ? (
              <>
                <div className="mt-4 grid grid-cols-2 gap-2 border-t border-[var(--hairline)] pt-3 sm:grid-cols-4">
                  <Metric label="公开房间号" value={session.publicRoomId} mono />
                  <Metric label="链路" value={connected ? linkLabel(session.link) : '未建立'} />
                  <Metric label="信令" value={connected ? signalingLabel(session.link.signaling) : '—'} />
                  <Metric label="RTT" value={connected ? `${session.rtt} ms` : '—'} mono />
                </div>

                {session.remoteProfile ? (
                  <div className="mt-3 flex items-center gap-2.5 border-t border-[var(--hairline)] pt-3">
                    <Avatar
                      initial={initialOf(session.remoteProfile.name)}
                      color={session.remoteProfile.color}
                      avatar={session.remoteProfile.avatar}
                      size="md"
                      ring
                    />
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-[var(--text-strong)]">{session.remoteProfile.name}</p>
                      <p className="truncate text-[10.5px] text-[var(--text-faint)]">对端 · {session.remoteProfile.device || '未知设备'}</p>
                    </div>
                  </div>
                ) : null}

                {connected && session.link.path !== 'P2P' && session.link.hop.local > 0 ? (
                  <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                    链路 RTT = 本机到中继 {session.link.hop.local} ms + 对端到中继{' '}
                    {session.link.hop.remote > 0 ? `${session.link.hop.remote} ms` : '（测速中）'} + 中继转发；测速只算了第一段。
                  </p>
                ) : null}

                <div className="mt-4">
                  {connected ? (
                    <GlassSlideToConfirm
                      size="md"
                      pendingLabel="正在断开"
                      successLabel="已断开"
                      resetAfter={2400}
                      onConfirm={async () => {
                        await disconnectLink()
                      }}
                    >
                      滑动断开隧道
                    </GlassSlideToConfirm>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <GlassButton
                        size="lg"
                        material="tinted"
                        className="bg-[#5b6cff] text-white"
                        icon={<HugeiconsIcon icon={PowerIcon} />}
                        onClick={() => void reconnectLink()}
                        disabled={session.joining}
                      >
                        {session.joining ? '正在连接' : '重新连接隧道'}
                      </GlassButton>
                      <span className="text-[11px] text-[var(--text-faint)]">
                        {session.disconnected ? '上次断开：刚刚 · 房间仍保留' : '链路尚未建立'}
                      </span>
                    </div>
                  )}
                </div>

                <div className="mt-4 border-t border-[var(--hairline)] pt-3">
                  <Switch
                    size="sm"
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
              </>
            ) : (
              <div className="mt-4">
                <GlassButton size="lg" material="tinted" className="bg-[#5b6cff] text-white" onClick={() => navigate('lobby')}>
                  去大厅
                </GlassButton>
              </div>
            )}
          </div>
        </Panel>

        {/* ── 连接方式 ─────────────────────────────────────────────── */}
        <Panel>
          <PanelHead title="连接方式" meta="在房间里切换会立即重连" />
          <div className="px-5 pb-4">
            <GlassTabs
              aria-label="连接模式"
              size="md"
              value={preference}
              onValueChange={(next) => setRelayPreference(next as RelayPreference)}
              options={RELAY_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
            />
            <p className="mt-2.5 text-[11.5px] leading-relaxed text-[var(--text-soft)]">{RELAY_COPY[preference] ?? RELAY_COPY.auto}</p>
            <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
              同一局域网内的两台设备会自动建立直连（WebRTC），语音、聊天与端口转发不再经过中继；打不通时自动回到上面的中继。原生引擎（mesh-peer）之间则先试 UDP P2P，再试 TURN，最后才落到中继。
            </p>

            <div className="mt-4 flex flex-wrap items-end gap-3">
              <GlassSelect
                label="中继端点"
                className="w-[300px]"
                value={preference === 'auto' ? activeEndpoint : preference}
                onValueChange={(next) => next && setRelayPreference(next as RelayPreference)}
                options={ENDPOINT_IDS.filter(configured).map((id) => ({
                  value: id,
                  label: `${ENDPOINT_NAME[id]} · ${relayLatency[id] > 0 ? `${relayLatency[id]} ms` : '未测速'}`,
                }))}
              />
              <GlassActionButton
                size="lg"
                pendingLabel="正在测速"
                successLabel="测速完成"
                resetAfter={3200}
                onAction={async () => {
                  await retest()
                }}
              >
                重新测速
              </GlassActionButton>
              <span className="pb-3 text-[11px] text-[var(--text-faint)]">
                {ENDPOINT_IDS.some((id) => relayLatency[id] > 0) ? '上次测速已记录' : '还没有测速记录'}
              </span>
            </div>
          </div>
        </Panel>

        {/* ── 端口映射 ─────────────────────────────────────────────── */}
        <Panel>
          <PanelHead
            title="端口映射"
            meta={`${ports.length} 条`}
            actions={
              <GlassDialog open={portOpen} onOpenChange={setPortOpen}>
                <GlassDialogTrigger size="sm" icon={<HugeiconsIcon icon={PlusSignIcon} />}>
                  添加映射
                </GlassDialogTrigger>
                <GlassDialogContent>
                  <GlassDialogTitle>添加端口映射</GlassDialogTitle>
                  <GlassDialogDescription>
                    在本机监听一个端口，把流量经加密链路转发到对端机器上的服务。对端地址只允许回环地址（127.0.0.1 / localhost）。
                  </GlassDialogDescription>
                  <form
                    method="dialog"
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void submitPort()
                    }}
                  >
                    <div className="flex flex-col gap-1.5">
                      <span className="px-1 text-[12px] font-medium opacity-70">本地端口</span>
                      <GlassInput
                        size="md"
                        aria-label="本地端口"
                        placeholder="27015"
                        inputMode="numeric"
                        value={local}
                        onValueChange={(next) => setLocal(next.replace(/\D/g, '').slice(0, 5))}
                        className="w-full"
                      />
                    </div>
                    <GlassSelect
                      label="协议"
                      className="w-full"
                      value={proto}
                      onValueChange={(next) => next && setProto(next as 'TCP' | 'UDP')}
                      options={[
                        { value: 'UDP', label: 'UDP' },
                        { value: 'TCP', label: 'TCP' },
                      ]}
                    />
                    <div className="flex flex-col gap-1.5">
                      <span className="px-1 text-[12px] font-medium opacity-70">对端地址</span>
                      <GlassInput
                        size="md"
                        aria-label="对端地址"
                        placeholder="127.0.0.1:7777"
                        inputClassName="font-mono"
                        value={target}
                        onValueChange={setTarget}
                        className="w-full"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <span className="px-1 text-[12px] font-medium opacity-70">备注</span>
                      <GlassInput
                        size="md"
                        aria-label="备注"
                        placeholder="泰拉瑞亚"
                        value={note}
                        onValueChange={(next) => setNote(next.slice(0, 24))}
                        className="w-full"
                      />
                    </div>
                    <GlassDialogFooter>
                      <GlassDialogClose>取消</GlassDialogClose>
                      <GlassDialogClose type="submit" variant="solid">
                        添加
                      </GlassDialogClose>
                    </GlassDialogFooter>
                  </form>
                </GlassDialogContent>
              </GlassDialog>
            }
          />
          <div className="px-3 pb-3">
            <div className="grid grid-cols-[90px_70px_1fr_1fr_36px] items-center gap-2 px-2 pb-1.5 text-[10px] tracking-[0.1em] text-[var(--text-faint)] uppercase">
              <span>本地端口</span>
              <span>协议</span>
              <span>对端地址</span>
              <span>备注</span>
              <span />
            </div>
            {ports.map((port) => (
              <div
                key={port.id}
                className="grid grid-cols-[90px_70px_1fr_1fr_36px] items-center gap-2 rounded-xl px-2 py-1.5 font-mono text-[11px] text-[var(--text-soft)] hover:bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)]"
              >
                <span className="text-[var(--text-strong)]">{port.local}</span>
                <span className="text-[10px]">{port.proto}</span>
                <span>{port.target}</span>
                <span className="truncate font-sans text-[10.5px] text-[var(--text-faint)]">{port.note}</span>
                <button
                  type="button"
                  aria-label={`删除 ${port.local} 端口映射`}
                  onClick={() => void removePort(port.id)}
                  className="press grid size-7 place-items-center rounded-full text-[var(--text-faint)] hover:bg-rose-500/12 hover:text-rose-400"
                >
                  <HugeiconsIcon icon={Delete02Icon} className="size-3.5" />
                </button>
              </div>
            ))}
            {ports.length === 0 ? <p className="px-2 py-6 text-center text-[11px] text-[var(--text-faint)]">还没有端口映射</p> : null}
            <p className="px-2 pt-2 text-[10.5px] text-[var(--text-faint)]">
              {desktopAvailable
                ? '桌面端会在链路就绪时自动打开这些端口，链路断开时关闭。'
                : '浏览器不能监听本机端口：映射会保存下来，在桌面端打开时才真正生效。'}
            </p>
          </div>
        </Panel>

        {/* ── 诊断日志 ─────────────────────────────────────────────── */}
        <Panel>
          <PanelHead
            title="诊断日志"
            meta={`${timeline.length} 条`}
            actions={
              <GlassButton size="sm" icon={<HugeiconsIcon icon={RefreshIcon} />} onClick={() => void diagnose()} disabled={running || !session}>
                {running ? '运行中' : '重新诊断'}
              </GlassButton>
            }
          />
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
            {timeline.length === 0 ? (
              <p className="py-6 text-center text-[11px] text-[var(--text-faint)]">点「运行诊断」逐项检查后端、信令、中继、加密、语音与端口映射</p>
            ) : (
              <ol className="flex flex-col">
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
          </div>
        </Panel>
      </div>

      {/* ── 右栏 ─────────────────────────────────────────────────── */}
      <aside className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1 [&>*]:shrink-0">
        <GlassCard className="p-4">
          <div className="flex items-center justify-between">
            <Eyebrow>实时吞吐</Eyebrow>
            <Chip tone={connected ? 'good' : 'bad'}>{connected ? '传输中' : '已停止'}</Chip>
          </div>
          <div className="mt-2 flex items-end justify-between">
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
            <Sparkline data={throughput.down.length > 1 ? throughput.down : [0, 0]} color="#22d3ee" height={54} />
            <Sparkline data={throughput.up.length > 1 ? throughput.up : [0, 0]} color="#8b7bff" height={38} fill={false} />
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2 border-t border-[var(--hairline)] pt-2.5 text-center">
            <MiniStat label="RTT" value={connected && session ? `${session.rtt} ms` : '—'} />
            <MiniStat label="语音抖动" value={session?.voice.state === 'on' ? `${session.voice.stats.jitterMs} ms` : '—'} />
            <MiniStat label="语音丢包" value={voiceLoss(session)} />
          </div>
        </GlassCard>

        <Panel>
          <PanelHead title="链路建立过程" meta="信令 → 密钥 → 通道" />
          <div className="flex flex-col gap-3 px-5 pb-4">
            <Step done={Boolean(session?.link.signalingConnected)} title="连接信令" detail={session ? `${signalingLabel(session.link.signaling)} · ${session.link.signalingConnected ? '已连接' : '未连接'}` : '进入房间后开始'} />
            <Step done={Boolean(session?.link.remotePeerId)} title="交换公钥" detail={session?.link.remotePeerId ? `对端 ${session.remoteProfile?.name || session.link.remotePeerId}` : '等待对端'} />
            <Step done={Boolean(session?.link.e2ee)} title="派生端到端密钥" detail={CRYPTO_SUITE} />
            <Step done={Boolean(connected)} title="链路就绪" detail={connected && session ? linkLabel(session.link) : '等待中继'} />
            <Step
              done={session?.link.direct.state === 'open'}
              title="直连通道"
              detail={
                session?.link.direct.state === 'open'
                  ? session.link.direct.detail
                  : session?.link.direct.state === 'connecting'
                    ? '正在协商'
                    : session?.link.direct.state === 'failed'
                      ? `${session.link.direct.detail}，继续走中继`
                      : '同一局域网内自动建立'
              }
            />
          </div>
        </Panel>

        <Panel>
          <PanelHead title="小提示" meta="常见问题" />
          <div className="flex flex-col gap-3 px-5 pb-4">
            <Tip icon={<HugeiconsIcon icon={Alert02Icon} />} title="局域网直连">
              两台设备在同一个局域网时，链路会自动切到局域网直连，流量不出路由器。跨网段、开了 AP 隔离或防火墙拦了浏览器的 UDP 时只能走中继。
            </Tip>
            <Tip icon={<HugeiconsIcon icon={ServerIcon} />} title="游戏里看不到房间">
              这不是虚拟网卡：需要把游戏指向本机的映射端口，或让对端连你映射出去的端口。局域网广播发现不会跨过隧道。
            </Tip>
            <Tip icon={<HugeiconsIcon icon={Shield01Icon} />} title="流量是否加密">
              设备之间用 {CRYPTO_SUITE} 端到端加密；中继节点只转发密文，不记录内容。房间码的后半段从不发给中继。
            </Tip>
            <Divider />
            <div className="flex items-center gap-2 text-[10.5px] text-[var(--text-faint)]">
              <HugeiconsIcon icon={GlobeIcon} className="size-3.5" />
              {ENDPOINT_IDS.filter(configured)
                .map((id) => `${ENDPOINT_NAME[id]} ${endpointAddress(id)}`)
                .join(' · ')}
            </div>
          </div>
        </Panel>
      </aside>
    </div>
  )
}

function voiceLoss(session: ReturnType<typeof app.get>['session']): string {
  if (!session || session.voice.state !== 'on') return '—'
  const { received, lost } = session.voice.stats
  const total = received + lost
  return total > 0 ? `${((lost / total) * 100).toFixed(1)}%` : '0.0%'
}

function Metric({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="text-[9.5px] tracking-[0.12em] text-[var(--text-faint)] uppercase">{label}</p>
      <p className={mono ? 'mt-0.5 font-mono text-[12px] font-medium' : 'mt-0.5 text-[12px] font-medium'}>{value}</p>
    </div>
  )
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[9.5px] text-[var(--text-faint)]">{label}</p>
      <p className="mt-0.5 font-mono text-[11px] font-medium">{value}</p>
    </div>
  )
}

function Step({ done, title, detail }: { done: boolean; title: string; detail: string }) {
  return (
    <div className="flex items-start gap-2.5">
      <span
        className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full"
        style={{ background: done ? 'color-mix(in srgb, #34d399 18%, transparent)' : 'color-mix(in srgb, var(--text-strong) 8%, transparent)' }}
      >
        <HugeiconsIcon icon={done ? CheckmarkCircle02Icon : Route01Icon} className={done ? 'size-3.5 text-emerald-400' : 'size-3.5 text-[var(--text-faint)]'} />
      </span>
      <div className="min-w-0">
        <p className="text-[11.5px] font-medium">{title}</p>
        <p className="mt-0.5 text-[10.5px] leading-snug text-[var(--text-faint)]">{detail}</p>
      </div>
    </div>
  )
}

function Tip({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <span className="mt-0.5 text-[var(--text-faint)] [&_svg]:size-4">{icon}</span>
      <div className="min-w-0">
        <p className="text-[11.5px] font-medium">{title}</p>
        <p className="mt-0.5 text-[10.5px] leading-relaxed text-[var(--text-faint)]">{children}</p>
      </div>
    </div>
  )
}
