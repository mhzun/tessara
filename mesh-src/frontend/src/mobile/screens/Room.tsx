import {
  ArrowLeft01Icon,
  Copy01Icon,
  HeadphoneOffIcon,
  HeadphonesIcon,
  Mic01Icon,
  MicOff01Icon,
  PlusSignIcon,
  Route01Icon,
  SentIcon,
  Shield01Icon,
  SparklesIcon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useRef, useState } from 'react'

import { linkLabel } from '@/app/labels'
import { GlassActionButton, GlassButton, GlassButtonGroup, GlassButtonGroupItem, GlassTabs } from '@/components/liquid-glass'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { GlassSelect } from '@/components/liquid-glass/glass-select'
import { toast } from '@/components/liquid-glass/glass-toast'

import {
  clearChat,
  copyText,
  launchGame,
  leaveRoom,
  navigate,
  reconnectLink,
  retryVoice,
  sendChat,
  setVoiceOptions,
  updateRoom,
} from '@/core/actions'
import { app, type SessionSnapshot } from '@/core/state'
import { useStore } from '@/core/store'
import { useInputValue } from '@/core/useInputValue'
import { GAMES, clockTime, gameById, prettyCode } from '@/data/catalog'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/device'

import { ConfirmSheet } from '../app/Sheet'
import {
  Avatar,
  Card,
  Chip,
  Divider,
  Eyebrow,
  GameTile,
  IconButton,
  LineChart,
  ListRow,
  Meter,
  PingBars,
  Section,
  SOFT_GLASS,
  Stat,
  StatusDot,
} from '../app/ui'

type Tab = 'overview' | 'members' | 'chat' | 'settings'

const TABS: { value: Tab; label: string }[] = [
  { value: 'overview', label: '概览' },
  { value: 'members', label: '成员' },
  { value: 'chat', label: '聊天' },
  { value: 'settings', label: '设置' },
]

/** 复制并给一次触觉反馈：写剪贴板与提示都在动作层。 */
function copy(text: string, label: string) {
  haptic('success')
  void copyText(text, label)
}

/** 语音频道的一句话状态：没起来时如实说明原因。 */
function voiceLabel(session: SessionSnapshot): string {
  const { voice, room } = session
  if (voice.state === 'on') return `已连接 · ${Math.round(voice.options.bitrate / 1000)} kbps`
  if (voice.state === 'starting') return '启动中'
  if (voice.state === 'failed') return '不可用'
  return room.voice ? '未加入' : '房间未开语音'
}

export function Room() {
  const session = useStore(app, (state) => state.session)
  const [tab, setTab] = useState<Tab>('overview')
  const [leaveOpen, setLeaveOpen] = useState(false)

  // 不在房间：外壳的导航栏照常显示，这里只给空态，不钉通话条。
  if (!session) return <NoRoom />

  const { room, link } = session
  const connected = link.phase === 'ready'
  const status = connected ? '联机中' : session.joining && session.peers.length >= 2 ? '连接中' : session.disconnected ? '已断开' : session.linkError ? '链路失败' : '等待对端'
  const tone = connected ? 'good' : session.disconnected || session.linkError ? 'bad' : 'warn'

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ── 顶部：房间名、链路状态与房间码 ─────────────────────────────── */}
      <div className="flex shrink-0 items-start gap-2.5 px-4 pb-2">
        <IconButton label="返回大厅" onClick={() => navigate('lobby')} className="mt-0.5">
          <HugeiconsIcon icon={ArrowLeft01Icon} />
        </IconButton>

        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <h1 className="truncate text-[16px] font-semibold tracking-tight text-[var(--text-strong)]">{room.name}</h1>
            <Chip tone={tone} className="shrink-0">
              <StatusDot tone={tone} pulse={connected} />
              {status}
            </Chip>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-[var(--text-faint)]">
            <button
              type="button"
              onClick={() => copy(session.code, '房间码')}
              className="tap flex shrink-0 items-center gap-1 rounded-full border border-[var(--panel-border)] px-1.5 py-[1px] font-mono text-[10.5px] tracking-[0.1em] text-[var(--text-soft)]"
            >
              {prettyCode(session.code)}
              <HugeiconsIcon icon={Copy01Icon} className="size-3" />
            </button>
            <span className="truncate">{gameById(room.game).name}</span>
            <span className="opacity-40">·</span>
            <span className="shrink-0">
              {session.members.length}/{room.max}
            </span>
            <span className="opacity-40">·</span>
            <span className={cn('shrink-0', connected && 'text-emerald-500 dark:text-emerald-400')}>
              {connected ? linkLabel(link) : '未建立'}
            </span>
          </div>
          {session.linkError ? (
            <div className="mt-1.5 flex items-center gap-2 text-[11px] text-rose-500 dark:text-rose-400">
              <span className="min-w-0 flex-1">{session.linkError}</span>
              <button type="button" className="tap shrink-0 underline" onClick={() => void reconnectLink()}>
                重试
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* ── 分区 ───────────────────────────────────────────────────────── */}
      <div className="shrink-0 px-4 pb-2">
        <GlassTabs
          aria-label="房间分区"
          size="lg"
          className="w-full"
          value={tab}
          onValueChange={(next) => {
            haptic('light')
            setTab(next as Tab)
          }}
          options={TABS}
        />
      </div>

      {/* ── 正文 ───────────────────────────────────────────────────────── */}
      {tab === 'chat' ? (
        <Chat session={session} />
      ) : (
        <div className="page px-4 md:px-6">
          <div className="flex flex-col gap-4 pt-1 pb-[var(--page-bottom)] md:grid md:grid-cols-2 md:items-start md:gap-4">
            {tab === 'overview' ? <Overview session={session} /> : null}
            {tab === 'members' ? <Members session={session} /> : null}
            {tab === 'settings' ? <RoomSettings session={session} onLeave={() => setLeaveOpen(true)} /> : null}
          </div>
        </div>
      )}

      {/* ── 通话条：这一页自己的底栏（外壳在房间里会收起导航栏） ─────────── */}
      <CallBar session={session} onLeave={() => setLeaveOpen(true)} />

      <ConfirmSheet
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        title={`离开「${room.name}」？`}
        description="链路会断开，语音与端口转发随之停止。房间本身会保留，朋友仍可凭房间码加入。"
        confirmLabel="离开房间"
        destructive
        onConfirm={() => void leaveRoom()}
      />
    </div>
  )
}

/* ── 概览 ──────────────────────────────────────────────────────────────── */

function Overview({ session }: { session: SessionSnapshot }) {
  const { room, link, voice } = session
  const game = gameById(room.game)
  const connected = link.phase === 'ready'
  const shell = useStore(app, (state) => state.desktop.available)
  const desktopOnly = useStore(app, (state) => state.desktop.platform === 'desktop')
  const total = voice.stats.received + voice.stats.lost
  const loss = total > 0 ? ((voice.stats.lost / total) * 100).toFixed(1) : null

  return (
    <>
      {/* 这个房间对应的游戏 */}
      <Card className="relative overflow-hidden md:col-span-2">
        <div
          aria-hidden
          className="absolute inset-0"
          style={{ background: `linear-gradient(125deg, ${game.from}33, ${game.to}14 55%, transparent)` }}
        />
        <div className="relative p-4">
          <div className="flex items-start gap-3">
            <GameTile from={game.from} to={game.to} label={game.short} size={52} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <h2 className="truncate text-[14.5px] font-semibold">{game.name}</h2>
                <Chip tone="brand">
                  {room.game ? (game.transport === 'lan' ? '局域网联机' : game.transport === 'p2p' ? 'P2P 联机' : '专用服务器') : '未选择'}
                </Chip>
              </div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-soft)]">
                {connected
                  ? '链路已就绪。在隧道页配置端口映射，把本机端口转发到对端；语音可以直接用。'
                  : '链路建立后，语音与端口转发会自动可用。'}
                {desktopOnly
                  ? ' 桌面端可以直接启动游戏。'
                  : shell
                    ? ' 安卓端不能启动游戏，请在桌面端打开。'
                    : ' 浏览器里不能启动游戏，请在桌面端打开。'}
              </p>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-2">
            {/* 浏览器里只会提示「无法启动」，所以这里不给假的成功态，如实标「仅桌面端」。 */}
            {desktopOnly ? (
              <GlassActionButton
                size="lg"
                material="tinted"
                className={SOFT_GLASS}
                pendingLabel="正在启动"
                successLabel="已启动"
                resetAfter={4000}
                onAction={async () => {
                  await launchGame(room.game)
                }}
              >
                启动游戏
              </GlassActionButton>
            ) : (
              <GlassButton size="lg" material="tinted" className={SOFT_GLASS} onClick={() => void launchGame(room.game)}>
                启动游戏
              </GlassButton>
            )}
            {!desktopOnly ? <Chip>仅桌面端</Chip> : null}
            <IconButton label="复制房间码" onClick={() => copy(session.code, '房间码')}>
              <HugeiconsIcon icon={Copy01Icon} />
            </IconButton>
          </div>

          {session.isHost ? (
            <GlassSelect
              label="游戏"
              className="mt-3 w-full"
              value={room.game ?? ''}
              onValueChange={(next) => void updateRoom({ game: next || null })}
              options={[{ value: '', label: '未指定' }, ...GAMES.map((item) => ({ value: item.id, label: item.name }))]}
            />
          ) : null}

          <div className="mt-3.5 grid grid-cols-4 gap-2 border-t border-[var(--hairline)] pt-3">
            <Stat label="公开房间号" value={session.publicRoomId} mono />
            <Stat label="链路" value={connected ? linkLabel(link) : '未建立'} />
            <Stat label="加密" value={link.e2ee ? 'AES-256-GCM' : '未建立'} />
            <Stat label="语音丢包" value={loss === null ? '—' : `${loss}%`} />
          </div>
        </div>
      </Card>

      <Throughput session={session} />

      <Ports />

      {!connected ? (
        <Card className="border-rose-500/30 bg-rose-500/8 p-4 md:col-span-2">
          <p className="text-[13px] font-semibold text-rose-500 dark:text-rose-400">
            {session.joining ? '正在建立链路' : session.disconnected ? '链路已断开' : '链路未建立'}
          </p>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-soft)]">
            {session.linkError || link.error || '重新连接后语音与端口映射会自动恢复。'}
          </p>
          <div className="mt-3 flex items-center gap-2">
            <GlassButton size="md" onClick={() => void reconnectLink()} disabled={session.joining}>
              {session.joining ? '正在连接' : '重新连接'}
            </GlassButton>
            <GlassButton size="md" material="tinted" className={SOFT_GLASS} onClick={() => navigate('tunnel')}>
              去隧道页
            </GlassButton>
          </div>
        </Card>
      ) : null}
    </>
  )
}

function Throughput({ session }: { session: SessionSnapshot }) {
  const meters = useStore(app, (state) => state.meters)
  const [range, setRange] = useState<'30s' | '60s'>('60s')
  const { throughput, voice } = session
  const connected = session.link.phase === 'ready'
  const count = range === '30s' ? 30 : 60
  const down = throughput.down.slice(-count)
  const up = throughput.up.slice(-count)
  const total = voice.stats.received + voice.stats.lost
  const loss = total > 0 ? ((voice.stats.lost / total) * 100).toFixed(1) : null

  return (
    <Section
      title="链路吞吐"
      meta={range === '30s' ? '最近 30 秒' : '最近 1 分钟'}
      action={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setRange(range === '30s' ? '60s' : '30s')}
            className="tap rounded-full border border-[var(--panel-border)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-soft)]"
          >
            {range === '30s' ? '看 1 分钟' : '看 30 秒'}
          </button>
          <button type="button" onClick={() => navigate('tunnel')} className="tap flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--brand)]">
            详情
            <HugeiconsIcon icon={Route01Icon} className="size-3.5" />
          </button>
        </div>
      }
    >
      <Card>
        <div className="px-4 pt-3">
          <div className="flex items-baseline gap-5">
            <div>
              <p className="text-[10px] tracking-[0.1em] text-[var(--text-faint)] uppercase">下行</p>
              <p className="mt-0.5 text-[19px] leading-none font-semibold">
                {meters.down}
                <span className="ml-1 text-[10px] font-medium text-[var(--text-faint)]">kbps</span>
              </p>
            </div>
            <div>
              <p className="text-[10px] tracking-[0.1em] text-[var(--text-faint)] uppercase">上行</p>
              <p className="mt-0.5 text-[19px] leading-none font-semibold">
                {meters.up}
                <span className="ml-1 text-[10px] font-medium text-[var(--text-faint)]">kbps</span>
              </p>
            </div>
            <div className="ml-auto flex flex-col items-end gap-1 text-[10px] text-[var(--text-faint)]">
              <span className="flex items-center gap-1.5">
                <span className="h-1 w-3.5 rounded-full bg-[#22d3ee]" />
                下行
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-1 w-3.5 rounded-full bg-[#8b7bff]" />
                上行
              </span>
            </div>
          </div>
          {down.length > 1 ? (
            <LineChart
              className="mt-3"
              height={112}
              series={[
                { data: down, color: '#22d3ee', label: '下行' },
                { data: up, color: '#8b7bff', label: '上行' },
              ]}
            />
          ) : (
            <p className="py-12 text-center text-[11px] text-[var(--text-faint)]">链路建立后开始采样，每秒一个点</p>
          )}
        </div>
        <div className="mt-1 grid grid-cols-3 gap-2 border-t border-[var(--hairline)] px-4 py-3">
          <Stat label="RTT" value={connected ? String(session.rtt) : '—'} unit="ms" mono />
          <Stat label="语音抖动" value={voice.state === 'on' ? String(voice.stats.jitterMs) : '—'} unit="ms" mono />
          <Stat label="语音丢包" value={loss === null ? '—' : `${loss}%`} mono />
        </div>
      </Card>
    </Section>
  )
}

function Ports() {
  const ports = useStore(app, (state) => state.prefs.ports)
  const desktopAvailable = useStore(app, (state) => state.desktop.available)

  return (
    <Section
      title="端口映射"
      meta={`${ports.length} 条${desktopAvailable ? '' : ' · 桌面端生效'}`}
      action={
        <button type="button" onClick={() => navigate('tunnel')} className="tap text-[11.5px] font-medium text-[var(--brand)]">
          管理
        </button>
      }
    >
      <Card className="overflow-hidden">
        {ports.length === 0 ? (
          <p className="px-4 py-6 text-center text-[11px] text-[var(--text-faint)]">还没有端口映射，在隧道页添加</p>
        ) : (
          ports.map((port, index) => (
            <div key={port.id}>
              {index > 0 ? <Divider className="ml-4" /> : null}
              <div className="flex min-h-[52px] items-center gap-2 px-4 py-2">
                <span className="w-[64px] shrink-0 font-mono text-[12.5px] text-[var(--text-strong)]">{port.local}</span>
                <span className="w-[38px] shrink-0 font-mono text-[10.5px] text-[var(--text-faint)]">{port.proto}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[var(--text-soft)]">{port.target}</span>
                <span className="max-w-[80px] shrink-0 truncate text-[10.5px] text-[var(--text-faint)]">{port.note}</span>
              </div>
            </div>
          ))
        )}
      </Card>
      <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
        {desktopAvailable
          ? '链路就绪时会自动打开这些端口，链路断开时关闭。'
          : '浏览器不能监听本机端口：映射会保存下来，在桌面端打开时才真正生效。'}
      </p>
    </Section>
  )
}

/* ── 成员 ──────────────────────────────────────────────────────────────── */

function Members({ session }: { session: SessionSnapshot }) {
  const { room, members, voice } = session
  const options = voice.options
  const speaking = members.filter((member) => member.voice === 'speaking').length
  const emptySlots = Math.max(0, Math.min(2, room.max - members.length))

  return (
    <>
      <Card className="p-4 md:col-span-2">
        <div className="flex items-center justify-between">
          <Eyebrow>语音频道</Eyebrow>
          <Chip tone={voice.state === 'on' ? 'good' : voice.state === 'failed' ? 'bad' : 'quiet'}>{voiceLabel(session)}</Chip>
        </div>
        {voice.error ? (
          <div className="mt-2 flex items-center gap-2 text-[10.5px] text-rose-500 dark:text-rose-400">
            <span className="min-w-0 flex-1">{voice.error}</span>
            <button type="button" className="tap shrink-0 underline" onClick={() => void retryVoice()}>
              重试
            </button>
          </div>
        ) : null}
        <div className="mt-2 flex items-center gap-2">
          <span className={cn('grid size-9 place-items-center rounded-full', options.muted ? 'bg-rose-500/16 text-rose-400' : 'bg-emerald-500/16 text-emerald-400')}>
            <HugeiconsIcon icon={options.muted ? MicOff01Icon : Mic01Icon} className="size-[18px]" />
          </span>
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium">{options.muted ? '麦克风静音' : '麦克风开启'}</p>
            <p className="text-[10.5px] text-[var(--text-faint)]">
              {options.deafened ? '扬声器已关闭' : '扬声器正常'} · {speaking} 人正在说话
            </p>
          </div>
          <button type="button" onClick={() => navigate('voice')} className="tap ml-auto text-[11.5px] font-medium text-[var(--brand)]">
            语音设置
          </button>
        </div>
      </Card>

      <Section
        title="成员"
        meta={`${members.length} / ${room.max}`}
        action={
          <button
            type="button"
            onClick={() => copy(session.code, '邀请链接')}
            className="tap flex h-8 items-center gap-1 rounded-full border border-[var(--panel-border)] px-2.5 text-[11.5px] font-medium text-[var(--text-soft)]"
          >
            <HugeiconsIcon icon={UserGroupIcon} className="size-3.5" />
            邀请
          </button>
        }
      >
        <Card className="overflow-hidden">
          {members.map((member, index) => (
            <div key={member.id}>
              {index > 0 ? <Divider className="ml-[60px]" /> : null}
              <ListRow
                leading={
                  <span className="relative">
                    <Avatar initial={member.initial} color={member.color} avatar={member.avatar} size="md" ring={member.voice === 'speaking'} dim={!member.online} />
                    {member.voice === 'speaking' ? (
                      <span className="absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full bg-emerald-500 ring-2 ring-[var(--background)]">
                        <span className="size-1.5 rounded-full bg-white" />
                      </span>
                    ) : null}
                  </span>
                }
                title={
                  <span className="flex items-center gap-1.5">
                    {member.name}
                    {member.role === 'host' ? <Chip tone="brand">房主</Chip> : null}
                  </span>
                }
                detail={
                  <span className="flex items-center gap-1.5">
                    {member.self ? (
                      '本机'
                    ) : member.online ? (
                      <>
                        <PingBars ping={member.ping || 999} />
                        {member.ping ? `${member.ping} ms` : '—'}
                      </>
                    ) : (
                      '离线'
                    )}
                    <span className="truncate font-mono text-[10px] opacity-70">{member.device}</span>
                    {member.voice === 'muted' ? ' · 已静音' : member.voice === 'speaking' ? ' · 说话中' : ''}
                  </span>
                }
                trailing={
                  <HugeiconsIcon
                    icon={member.voice === 'muted' ? MicOff01Icon : Mic01Icon}
                    className={cn('size-4', member.voice === 'muted' ? 'text-rose-400' : 'text-emerald-400')}
                  />
                }
              />
            </div>
          ))}
          {Array.from({ length: emptySlots }).map((_, index) => (
            <div key={`empty-${index}`}>
              <Divider className="ml-[60px]" />
              <div className="flex min-h-[56px] items-center gap-3 px-3 py-2.5 opacity-45">
                <span className="grid size-[38px] shrink-0 place-items-center rounded-full border border-dashed border-[var(--panel-border)]" />
                <span className="text-[11.5px] text-[var(--text-faint)]">等待好友加入…</span>
              </div>
            </div>
          ))}
        </Card>

        <button
          type="button"
          onClick={() => copy(session.code, '邀请链接')}
          className="tap flex min-h-[56px] w-full items-center gap-3 rounded-[22px] border border-dashed border-[var(--panel-border)] px-3 py-2.5 text-left"
        >
          <span className="grid size-9 place-items-center rounded-full border border-[var(--panel-border)]">
            <HugeiconsIcon icon={PlusSignIcon} className="size-4 text-[var(--text-soft)]" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[12.5px] font-medium text-[var(--text-soft)]">分享房间码邀请</span>
            <span className="block font-mono text-[10.5px] tracking-[0.12em] text-[var(--text-faint)]">{prettyCode(session.code)}</span>
          </span>
          <HugeiconsIcon icon={Copy01Icon} className="size-4 text-[var(--text-faint)]" />
        </button>
      </Section>

      <Section title="语音说明">
        <Card className="px-4 py-3">
          <div className="flex gap-2.5">
            <HugeiconsIcon icon={Shield01Icon} className="mt-0.5 size-4 shrink-0 text-[var(--text-faint)]" />
            <p className="text-[11.5px] leading-relaxed text-[var(--text-soft)]">流量端到端加密，中继只转发密文、不落盘。</p>
          </div>
        </Card>
      </Section>
    </>
  )
}

/* ── 聊天 ──────────────────────────────────────────────────────────────── */

function Chat({ session }: { session: SessionSnapshot }) {
  const { chat } = session
  const connected = session.link.phase === 'ready'
  const [draft, setDraft, draftRef] = useInputValue('')
  const scroller = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [chat])

  /* 键盘弹起时视口变矮：让最后一条消息留在键盘上方。 */
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const onResize = () => {
      const el = scroller.current
      if (el) el.scrollTop = el.scrollHeight
    }
    vv.addEventListener('resize', onResize)
    return () => vv.removeEventListener('resize', onResize)
  }, [])

  const send = () => {
    const text = draftRef.current.trim()
    if (!text || !connected) return
    haptic('light')
    setDraft('')
    void sendChat(text)
  }

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col" style={{ paddingBottom: 'var(--page-bottom)' }}>
      <div className="flex shrink-0 items-center gap-2 px-4 pt-1">
        <span className="text-[11px] text-[var(--text-faint)]">{chat.length} 条消息</span>
        <button
          type="button"
          onClick={() => clearChat()}
          disabled={chat.length === 0}
          className="tap ml-auto rounded-full border border-[var(--panel-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-soft)] disabled:opacity-40"
        >
          清空
        </button>
      </div>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
        <div className="flex flex-col gap-3.5 py-2">
          <div className="flex justify-center">
            <span className="rounded-full bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)] px-2.5 py-1 text-[10.5px] text-[var(--text-faint)]">
              房间创建于 {clockTime(new Date(session.startedAt))}
            </span>
          </div>

          {chat.length === 0 ? (
            <p className="py-10 text-center text-[11.5px] text-[var(--text-faint)]">还没有消息，打个招呼吧</p>
          ) : (
            chat.map((message) => (
              <div key={message.id} className={cn('flex gap-2.5', message.self && 'flex-row-reverse')}>
                <Avatar initial={message.initial} color={message.color} avatar={message.avatar} size="sm" />
                <div className={cn('min-w-0 max-w-[78%]', message.self && 'items-end text-right')}>
                  <div className={cn('flex items-baseline gap-1.5', message.self && 'justify-end')}>
                    <span className="text-[11.5px] font-semibold">{message.author}</span>
                    <span className="font-mono text-[9.5px] text-[var(--text-faint)]">{message.time}</span>
                    {message.pending ? <Chip>发送中</Chip> : null}
                  </div>
                  <div
                    className={cn(
                      'mt-1 rounded-[16px] px-3 py-2 text-[12.5px] leading-relaxed',
                      message.self
                        ? 'rounded-br-[6px] bg-[color-mix(in_srgb,var(--brand)_20%,transparent)] text-[var(--text-strong)]'
                        : 'rounded-bl-[6px] bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)] text-[var(--text-soft)]',
                    )}
                  >
                    {message.text}
                  </div>
                </div>
              </div>
            ))
          )}

          <div className="flex justify-center pt-1">
            <button
              type="button"
              onClick={() => copy(session.code, '邀请链接')}
              className="tap rounded-full border border-dashed border-[var(--panel-border)] px-3 py-1.5 text-[11px] text-[var(--text-faint)]"
            >
              分享房间码 {prettyCode(session.code)} 邀请好友
            </button>
          </div>
        </div>
      </div>

      <div className="shrink-0 border-t border-[var(--hairline)] px-3 py-2">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <textarea
              ref={composer}
              value={draft}
              onChange={(event) => setDraft(event.target.value.slice(0, 500))}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  send()
                }
              }}
              rows={1}
              enterKeyHint="send"
              placeholder={connected ? '发消息给房间…' : '链路就绪后才能发消息'}
              aria-label="聊天消息"
              className="max-h-24 min-h-[44px] w-full resize-none rounded-[16px] border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)] px-3.5 py-3 text-[16px] leading-tight text-[var(--text-strong)] outline-none placeholder:text-[var(--text-faint)] focus:border-[color-mix(in_srgb,var(--brand)_55%,transparent)] sm:text-[13px]"
            />
          </div>
          <button
            type="button"
            aria-label="发送"
            onClick={send}
            disabled={!draft.trim() || !connected}
            className={cn(
              'tap grid size-11 shrink-0 place-items-center rounded-full transition-colors',
              draft.trim() && connected
                ? 'bg-[#5b6cff] text-white'
                : 'bg-[color-mix(in_srgb,var(--text-strong)_8%,transparent)] text-[var(--text-faint)]',
            )}
          >
            <HugeiconsIcon icon={SentIcon} className="size-[18px]" />
          </button>
        </div>
      </div>
    </div>
  )
}

/* ── 设置 ──────────────────────────────────────────────────────────────── */

function RoomSettings({ session, onLeave }: { session: SessionSnapshot; onLeave: () => void }) {
  const { room, isHost, link, voice } = session
  const connected = link.phase === 'ready'
  const change = (patch: { locked?: boolean; voice?: boolean }) => void updateRoom(patch)
  const voiceText =
    voice.state === 'on' ? `${Math.round(voice.options.bitrate / 1000)} kbps · ${voice.options.stereo ? '立体声' : '单声道'}` : '未启动'

  return (
    <>
      <Section title="房间信息">
        <Card className="px-1 py-1">
          <ListRow
            dense
            title="房间码"
            trailing={<span className="font-mono text-[12.5px] tracking-[0.1em]">{prettyCode(session.code)}</span>}
            chevron
            onClick={() => copy(session.code, '房间码')}
          />
          <Divider className="ml-3" />
          <ListRow dense title="公开房间号" trailing={<span className="font-mono text-[12px]">{session.publicRoomId}</span>} />
          <Divider className="ml-3" />
          <ListRow dense title="房主" trailing={<span className="text-[12px]">{room.host || '—'}</span>} />
          <Divider className="ml-3" />
          <ListRow
            dense
            title="联机方式"
            trailing={<span className="text-[12px]">{connected ? linkLabel(link) : '未建立'}</span>}
            chevron
            onClick={() => navigate('tunnel')}
          />
          <Divider className="ml-3" />
          <ListRow dense title="语音" trailing={<span className="text-[12px]">{voiceText}</span>} chevron onClick={() => navigate('voice')} />
        </Card>
      </Section>

      <Section title="房间规则" meta={isHost ? '房主可改' : '仅房主可改'}>
        <Card className="px-4 py-1">
          <div className="py-3">
            <Switch
              size="md"
              label="允许中途加入"
              description="关掉后房间上锁，只有房主的好友能进"
              checked={!room.locked}
              disabled={!isHost}
              onChange={(next) => change({ locked: !next })}
            />
          </div>
          <Divider />
          <div className="py-3">
            <Switch
              size="md"
              label="仅好友可加入"
              description="凭房间码也进不来，除非你是房主的好友"
              checked={room.locked}
              disabled={!isHost}
              onChange={(next) => change({ locked: next })}
            />
          </div>
          <Divider />
          <div className="py-3">
            <Switch
              size="md"
              label="房间语音"
              description="进入房间后自动加入语音频道"
              checked={room.voice}
              disabled={!isHost}
              onChange={(next) => change({ voice: next })}
            />
          </div>
        </Card>
      </Section>

      <Section title="离开" className="md:col-span-2">
        <button
          type="button"
          onClick={onLeave}
          className="tap flex h-14 w-full items-center justify-center rounded-[22px] border border-rose-500/25 bg-rose-500/8 text-[15px] font-semibold text-rose-500 dark:text-rose-400"
        >
          离开房间
        </button>
        <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
          离开后链路会断开，语音与端口转发随之停止。房间本身会保留，朋友仍可凭房间码加入。
        </p>
      </Section>
    </>
  )
}

/* ── 通话条 ────────────────────────────────────────────────────────────── */

function CallBar({ session, onLeave }: { session: SessionSnapshot; onLeave: () => void }) {
  const meters = useStore(app, (state) => state.meters)
  const { voice } = session
  const options = voice.options
  const on = voice.state === 'on'

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--hairline)] bg-[color-mix(in_srgb,var(--background)_80%,transparent)] px-3 pt-2 backdrop-blur-2xl backdrop-saturate-150 md:left-[76px]"
      style={{ paddingBottom: 'max(8px, var(--safe-bottom))' }}
    >
      <div className="mx-auto flex max-w-[560px] flex-col gap-1.5">
        {/* 语音状态与两端电平：语音没起来时这里如实写明原因。 */}
        <div className="flex items-center gap-2 px-1">
          <StatusDot tone={on ? 'good' : voice.state === 'failed' ? 'bad' : 'idle'} pulse={on && meters.speaking} />
          <span className="min-w-0 truncate text-[10.5px] text-[var(--text-faint)]">{voiceLabel(session)}</span>
          {voice.error ? (
            <button type="button" onClick={() => void retryVoice()} className="tap shrink-0 text-[10.5px] text-rose-500 underline dark:text-rose-400">
              重试
            </button>
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <span className="text-[10px] text-[var(--text-faint)]">我</span>
            <Meter bars={10} level={meters.local / 100} active={on && !options.muted} className="h-3 w-12" />
            <span className="text-[10px] text-[var(--text-faint)]">对端</span>
            <Meter bars={10} level={meters.remote / 100} active={on && !options.deafened} color="#22d3ee" className="h-3 w-12" />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <GlassButtonGroup aria-label="语音控制" size="lg" material="tinted" className={`flex-1 ${SOFT_GLASS}`}>
            <GlassButtonGroupItem
              aria-label={options.muted ? '取消静音' : '静音麦克风'}
              reveal={options.muted ? '开麦' : '静音'}
              onClick={() => {
                haptic('light')
                void setVoiceOptions({ muted: !options.muted })
                toast(options.muted ? '麦克风已开启' : '麦克风已静音')
              }}
              className={options.muted ? 'text-rose-500 dark:text-rose-400' : undefined}
            >
              <HugeiconsIcon icon={options.muted ? MicOff01Icon : Mic01Icon} />
            </GlassButtonGroupItem>
            <GlassButtonGroupItem
              aria-label={options.deafened ? '取消闭麦' : '关闭扬声器'}
              reveal={options.deafened ? '开声' : '闭麦'}
              onClick={() => {
                haptic('light')
                void setVoiceOptions({ deafened: !options.deafened })
                toast(options.deafened ? '已恢复扬声器' : '已关闭扬声器')
              }}
              className={options.deafened ? 'text-rose-500 dark:text-rose-400' : undefined}
            >
              <HugeiconsIcon icon={options.deafened ? HeadphoneOffIcon : HeadphonesIcon} />
            </GlassButtonGroupItem>
            <GlassButtonGroupItem aria-label="语音设置" reveal="语音" onClick={() => navigate('voice')}>
              <HugeiconsIcon icon={SparklesIcon} />
            </GlassButtonGroupItem>
            <GlassButtonGroupItem aria-label="隧道" reveal="隧道" onClick={() => navigate('tunnel')}>
              <HugeiconsIcon icon={Route01Icon} />
            </GlassButtonGroupItem>
          </GlassButtonGroup>

          <GlassButton
            size="lg"
            material="tinted"
            className="shrink-0 bg-rose-500/16 text-rose-500 dark:text-rose-400"
            onClick={onLeave}
          >
            离开
          </GlassButton>
        </div>
      </div>
    </div>
  )
}

/* ── 不在房间 ──────────────────────────────────────────────────────────── */

function NoRoom() {
  return (
    <div className="page px-4 md:px-6">
      <div className="flex flex-col gap-4 pt-6 pb-[var(--page-bottom)]">
        <Card className="flex flex-col items-center px-6 py-10 text-center">
          <div className="mx-auto grid size-12 place-items-center rounded-full border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)]">
            <span className="font-mono text-[13px] text-[var(--text-faint)]">···</span>
          </div>
          <h2 className="mt-4 text-[17px] font-semibold tracking-tight">还没有加入房间</h2>
          <p className="mt-2 max-w-[300px] text-[11.5px] leading-relaxed text-[var(--text-soft)]">
            在大厅输入房间码，或者自己创建一个。加入后会自动建立端到端加密的链路，语音与端口转发随后可用。
          </p>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            <GlassButton size="lg" material="tinted" className="bg-[#5b6cff] text-white" onClick={() => navigate('lobby')}>
              去大厅加入房间
            </GlassButton>
            <GlassButton
              size="lg"
              onClick={() => toast('房间码格式', { description: '4 段 × 4 位字符，例如 ABCD-EFGH-IJKL-MNOP；由房主创建后发给你' })}
            >
              怎么拿到房间码
            </GlassButton>
          </div>
        </Card>
      </div>
    </div>
  )
}
