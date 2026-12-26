import {
  ArrowLeft01Icon,
  Copy01Icon,
  HeadphoneOffIcon,
  HeadphonesIcon,
  KeyboardIcon,
  Mic01Icon,
  MicOff01Icon,
  PlusSignIcon,
  Route01Icon,
  SentIcon,
  Shield01Icon,
  UserGroupIcon,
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
import { Switch } from '@/components/liquid-glass/controls/Switch'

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
import { initialOf } from '@/core/profile'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { useInputValue } from '@/core/useInputValue'
import { GAMES, gameById } from '@/data/catalog'
import type { ChatMessage, Member } from '@/data/types'
import { desktop } from '@/desktop/bridge'
import { linkLabel } from '../app/labels'
import { Avatar, Chip, Divider, Eyebrow, GameTile, LineChart, Panel, PanelHead, PingBars, StatusDot } from '../app/ui'

export function Room() {
  return (
    <div className="flex min-h-0 min-w-[1024px] flex-1 flex-col">
      <RoomHeader />

      {/* ── 三栏 ─────────────────────────────────────────────────────── */}
      <div className="grid min-h-0 min-w-[1024px] flex-1 grid-cols-[264px_minmax(0,1fr)_318px] gap-3 px-3 pt-3 pb-3">
        <MembersPanel />

        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1 [&>*]:shrink-0">
          <SessionCard />
          <ThroughputPanel />
          <PortsPanel />
        </div>

        <div className="flex min-h-0 flex-col gap-3">
          <ChatPanel />
          <RulesPanel />
        </div>
      </div>
    </div>
  )
}

function RoomHeader() {
  const session = useStore(app, (state) => state.session)
  if (!session) return null

  const { room, link } = session
  const connected = link.phase === 'ready'
  const status = connected ? '联机中' : session.joining && session.peers.length >= 2 ? '连接中' : session.disconnected ? '已断开' : session.linkError ? '链路失败' : '等待对端'
  const tone = connected ? 'good' : session.disconnected || session.linkError ? 'bad' : 'warn'

  return (
    <div className="flex shrink-0 items-start gap-3 px-4 pt-4">
      <GlassButton size="md" className="w-10 !px-0" aria-label="返回大厅" icon={<HugeiconsIcon icon={ArrowLeft01Icon} />} onClick={() => void leaveRoom()} />
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h1 className="truncate text-[17px] font-semibold tracking-tight text-[var(--text-strong)]">{room.name}</h1>
          <Chip tone={tone}>
            <StatusDot tone={tone} pulse={connected} />
            {status}
          </Chip>
          {connected ? <Chip tone={link.path === 'P2P' ? 'good' : 'quiet'}>{linkLabel(link)}</Chip> : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-faint)]">
          <button
            type="button"
            onClick={() => void copyText(session.code, '房间码')}
            className="press inline-flex items-center gap-1.5 rounded-full border border-[var(--panel-border)] px-2 py-0.5 font-mono text-[10.5px] tracking-[0.1em] text-[var(--text-soft)] hover:bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)]"
          >
            {session.code}
            <HugeiconsIcon icon={Copy01Icon} className="size-3" />
          </button>
          <span>{gameById(room.game).name}</span>
          <span className="opacity-40">·</span>
          <span>
            {session.members.length}/{room.max} 人
          </span>
          <span className="opacity-40">·</span>
          <span>房主 {room.host || '—'}</span>
          <span className="opacity-40">·</span>
          <span className={connected ? 'text-emerald-400' : undefined}>RTT {connected ? session.rtt : '—'} ms</span>
        </div>
        {session.linkError ? (
          <div className="mt-2 flex items-center gap-2 text-[11px] text-rose-400">
            <span>{session.linkError}</span>
            <button type="button" className="press underline" onClick={() => void reconnectLink()}>
              重试
            </button>
          </div>
        ) : null}
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-2">
        <GlassButtonGroup aria-label="房间操作" size="md">
          <GlassButtonGroupItem aria-label="复制房间码" reveal="邀请" onClick={() => void copyText(session.code, '房间码')}>
            <HugeiconsIcon icon={Copy01Icon} />
          </GlassButtonGroupItem>
          <GlassButtonGroupItem aria-label="打开隧道" reveal="隧道" onClick={() => navigate('tunnel')}>
            <HugeiconsIcon icon={Route01Icon} />
          </GlassButtonGroupItem>
          <GlassButtonGroupItem aria-label="语音设置" reveal="语音" onClick={() => navigate('voice')}>
            <HugeiconsIcon icon={Mic01Icon} />
          </GlassButtonGroupItem>
        </GlassButtonGroup>

        <GlassDialog alert>
          <GlassDialogTrigger className="w-[104px]">离开房间</GlassDialogTrigger>
          <GlassDialogContent>
            <GlassDialogTitle>离开「{room.name}」？</GlassDialogTitle>
            <GlassDialogDescription>链路会断开，语音与端口转发随之停止。房间本身会保留，朋友仍可凭房间码加入。</GlassDialogDescription>
            <GlassDialogFooter>
              <GlassDialogClose>取消</GlassDialogClose>
              <GlassDialogClose variant="solid" onClick={() => void leaveRoom()}>
                离开房间
              </GlassDialogClose>
            </GlassDialogFooter>
          </GlassDialogContent>
        </GlassDialog>
      </div>
    </div>
  )
}

function MembersPanel() {
  const session = useStore(app, (state) => state.session)
  if (!session) return null

  const { room, members, voice } = session
  const options = voice.options
  const voiceLabel =
    voice.state === 'on' ? '已连接 · 48 kHz' : voice.state === 'starting' ? '启动中' : voice.state === 'failed' ? '不可用' : room.voice ? '未加入' : '房间未开语音'
  const emptySlots = Math.max(0, Math.min(2, room.max - members.length))

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <Panel className="flex-1">
        <PanelHead
          title="成员"
          meta={`${members.length} / ${room.max}`}
          actions={
            <GlassButton size="sm" icon={<HugeiconsIcon icon={UserGroupIcon} />} onClick={() => void copyText(session.code, '邀请链接')}>
              邀请
            </GlassButton>
          }
        />
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {members.map((member) => (
            <MemberRow key={member.id} member={member} />
          ))}
          {Array.from({ length: emptySlots }).map((_, i) => (
            <div key={`empty-${i}`} className="flex items-center gap-2.5 rounded-2xl px-3 py-2 opacity-45">
              <span className="grid size-7 place-items-center rounded-full border border-dashed border-[var(--panel-border)]" />
              <span className="text-[11.5px] text-[var(--text-faint)]">等待好友加入…</span>
            </div>
          ))}
          <button
            type="button"
            onClick={() => void copyText(session.code, '邀请链接')}
            className="press mt-1 flex w-full items-center gap-2.5 rounded-2xl border border-dashed border-[var(--panel-border)] px-3 py-2 text-left hover:bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)]"
          >
            <span className="grid size-7 place-items-center rounded-full border border-[var(--panel-border)]">
              <HugeiconsIcon icon={PlusSignIcon} className="size-3.5 text-[var(--text-soft)]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] font-medium text-[var(--text-soft)]">分享房间码邀请</span>
              <span className="block font-mono text-[10px] tracking-[0.08em] text-[var(--text-faint)]">{session.code}</span>
            </span>
            <HugeiconsIcon icon={Copy01Icon} className="size-3.5 text-[var(--text-faint)]" />
          </button>
        </div>

        <div className="border-t border-[var(--hairline)] px-4 py-3">
          <div className="flex flex-col gap-1.5">
            <Fact label="公开房间号" value={session.publicRoomId} />
            <Fact label="房间码" value={session.code} />
            <Fact label="联机方式" value={session.link.phase === 'ready' ? linkLabel(session.link) : '未建立'} />
            <Fact label="语音" value={voice.state === 'on' ? `${Math.round(options.bitrate / 1000)} kbps · ${options.stereo ? '立体声' : '单声道'}` : '未启动'} />
          </div>
        </div>

        <div className="border-t border-[var(--hairline)] px-4 py-3">
          <div className="flex items-center justify-between">
            <Eyebrow>语音频道</Eyebrow>
            <Chip tone={voice.state === 'on' ? 'good' : voice.state === 'failed' ? 'bad' : 'quiet'}>{voiceLabel}</Chip>
          </div>
          {voice.error ? (
            <div className="mt-2 flex items-center gap-2 text-[10.5px] text-rose-400">
              <span className="min-w-0 flex-1">{voice.error}</span>
              <button type="button" className="press shrink-0 underline" onClick={() => void retryVoice()}>
                重试
              </button>
            </div>
          ) : null}
          <div className="mt-2.5 flex items-center gap-2">
            <GlassButtonGroup aria-label="语音控制" size="md">
              <GlassButtonGroupItem
                aria-label={options.muted ? '取消静音' : '静音麦克风'}
                reveal={options.muted ? '开麦' : '静音'}
                onClick={() => {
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
                  void setVoiceOptions({ deafened: !options.deafened })
                  toast(options.deafened ? '已恢复扬声器' : '已关闭扬声器')
                }}
                className={options.deafened ? 'text-rose-500 dark:text-rose-400' : undefined}
              >
                <HugeiconsIcon icon={options.deafened ? HeadphoneOffIcon : HeadphonesIcon} />
              </GlassButtonGroupItem>
              <GlassButtonGroupItem
                aria-label="按键说话"
                reveal="按键"
                onClick={() => {
                  const next = options.mode === 'ptt' ? 'vad' : 'ptt'
                  void setVoiceOptions({ mode: next, pttActive: false })
                  toast(next === 'ptt' ? '已切换为按键说话' : '已切换为语音激活')
                }}
                className={options.mode === 'ptt' ? 'text-[var(--brand)]' : undefined}
              >
                <HugeiconsIcon icon={KeyboardIcon} />
              </GlassButtonGroupItem>
            </GlassButtonGroup>
            <button
              type="button"
              onClick={() => navigate('voice')}
              className="press ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-soft)] hover:text-[var(--text-strong)]"
            >
              语音设置 →
            </button>
          </div>
        </div>
      </Panel>
    </div>
  )
}

function SessionCard() {
  const session = useStore(app, (state) => state.session)
  if (!session) return null

  const { room, link, voice } = session
  const game = gameById(room.game)
  const connected = link.phase === 'ready'
  const total = voice.stats.received + voice.stats.lost
  const loss = total > 0 ? ((voice.stats.lost / total) * 100).toFixed(1) : null

  return (
    <Panel>
      <div className="relative overflow-hidden rounded-[26px] p-5">
        <div aria-hidden className="absolute inset-0" style={{ background: `linear-gradient(125deg, ${game.from}2e, ${game.to}12 55%, transparent)` }} />
        <div className="relative flex items-start gap-4">
          <GameTile from={game.from} to={game.to} label={game.short} size={56} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-[15px] font-semibold">{game.name}</h2>
              <Chip tone="brand">{room.game ? (game.transport === 'lan' ? '局域网联机' : game.transport === 'p2p' ? 'P2P 联机' : '专用服务器') : '未选择'}</Chip>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-soft)]">
              {connected
                ? '链路已就绪。在隧道页配置端口映射，把本机端口转发到对端；语音可以直接用。'
                : '链路建立后，语音与端口转发会自动可用。'}
              {desktop.available ? ' 桌面端可以直接启动游戏。' : ' 浏览器里不能启动游戏，请在桌面端打开。'}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <GlassActionButton
                size="lg"
                pendingLabel="正在启动"
                successLabel="已启动"
                resetAfter={4000}
                onAction={async () => {
                  await launchGame(room.game)
                }}
              >
                启动游戏
              </GlassActionButton>
              <GlassButton size="lg" icon={<HugeiconsIcon icon={Copy01Icon} />} onClick={() => void copyText(session.code, '房间码')}>
                复制房间码
              </GlassButton>
              {session.isHost ? (
                <GlassSelect
                  label="游戏"
                  className="w-[200px]"
                  value={room.game ?? ''}
                  onValueChange={(next) => void updateRoom({ game: next || null })}
                  options={[{ value: '', label: '未指定' }, ...GAMES.map((item) => ({ value: item.id, label: item.name }))]}
                />
              ) : null}
            </div>
          </div>
        </div>

        <div className="relative mt-4 grid grid-cols-4 gap-2 border-t border-[var(--hairline)] pt-3">
          <Stat label="公开房间号" value={session.publicRoomId} mono />
          <Stat label="链路" value={connected ? linkLabel(link) : '未建立'} />
          <Stat label="加密" value={link.e2ee ? 'AES-256-GCM' : '未建立'} />
          <Stat label="语音丢包" value={loss === null ? '—' : `${loss}%`} />
        </div>
      </div>
    </Panel>
  )
}

function ThroughputPanel() {
  const [range, setRange] = useState<'30s' | '60s'>('60s')
  const throughput = useStore(app, (state) => state.session?.throughput ?? { up: [], down: [] })
  const meters = useStore(app, (state) => state.meters)
  const count = range === '30s' ? 30 : 60
  const down = throughput.down.slice(-count)
  const up = throughput.up.slice(-count)

  return (
    <Panel>
      <PanelHead
        title="链路吞吐"
        meta={range === '30s' ? '最近 30 秒' : '最近 1 分钟'}
        actions={
          <GlassTabs
            aria-label="吞吐时间范围"
            size="md"
            value={range}
            onValueChange={(next) => setRange(next as '30s' | '60s')}
            options={[
              { value: '30s', label: '30 秒' },
              { value: '60s', label: '1 分钟' },
            ]}
          />
        }
      />
      <div className="px-5 pb-4">
        <div className="flex items-baseline gap-6">
          <div>
            <p className="text-[10px] tracking-[0.12em] text-[var(--text-faint)] uppercase">下行</p>
            <p className="text-[19px] font-semibold text-[var(--text-strong)]">
              {meters.down}
              <span className="ml-1 text-[10px] font-medium text-[var(--text-faint)]">kbps</span>
            </p>
          </div>
          <div>
            <p className="text-[10px] tracking-[0.12em] text-[var(--text-faint)] uppercase">上行</p>
            <p className="text-[19px] font-semibold text-[var(--text-strong)]">
              {meters.up}
              <span className="ml-1 text-[10px] font-medium text-[var(--text-faint)]">kbps</span>
            </p>
          </div>
          <div className="ml-auto flex items-center gap-3 text-[10.5px] text-[var(--text-faint)]">
            <span className="flex items-center gap-1.5">
              <span className="h-1 w-4 rounded-full bg-[#22d3ee]" />
              下行
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-1 w-4 rounded-full bg-[#8b7bff]" />
              上行
            </span>
          </div>
        </div>
        {down.length > 1 ? (
          <LineChart
            className="mt-3"
            height={148}
            series={[
              { data: down, color: '#22d3ee', label: '下行' },
              { data: up, color: '#8b7bff', label: '上行' },
            ]}
          />
        ) : (
          <p className="py-12 text-center text-[11px] text-[var(--text-faint)]">链路建立后开始采样，每秒一个点</p>
        )}
      </div>
    </Panel>
  )
}

function PortsPanel() {
  const ports = useStore(app, (state) => state.prefs.ports)
  const available = useStore(app, (state) => state.desktop.available)

  return (
    <Panel className="grow">
      <PanelHead
        title="端口映射"
        meta={`${ports.length} 条${available ? '' : ' · 桌面端生效'}`}
        actions={
          <GlassButton size="sm" onClick={() => navigate('tunnel')}>
            管理
          </GlassButton>
        }
      />
      <div className="px-3 pb-3">
        <div className="grid grid-cols-[76px_64px_1fr_1fr] items-center gap-2 px-2 pb-1.5 text-[10px] tracking-[0.1em] text-[var(--text-faint)] uppercase">
          <span>本地端口</span>
          <span>协议</span>
          <span>对端地址</span>
          <span>备注</span>
        </div>
        {ports.length === 0 ? (
          <p className="px-2 py-6 text-center text-[11px] text-[var(--text-faint)]">还没有端口映射，在隧道页添加</p>
        ) : (
          ports.map((port) => (
            <div
              key={port.id}
              className="grid grid-cols-[76px_64px_1fr_1fr] items-center gap-2 rounded-xl px-2 py-1.5 font-mono text-[11px] text-[var(--text-soft)] hover:bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)]"
            >
              <span className="text-[var(--text-strong)]">{port.local}</span>
              <span className="text-[10px]">{port.proto}</span>
              <span>{port.target}</span>
              <span className="truncate font-sans text-[10.5px] text-[var(--text-faint)]">{port.note}</span>
            </div>
          ))
        )}
      </div>
    </Panel>
  )
}

function ChatPanel() {
  const chat = useStore(app, (state) => state.session?.chat ?? [])
  const connected = useStore(app, (state) => state.session?.link.phase === 'ready')
  const [draft, setDraft, draftRef] = useInputValue('')
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [chat])

  const send = () => {
    const text = draftRef.current.trim()
    if (!text) return
    setDraft('')
    void sendChat(text)
  }

  return (
    <Panel className="flex-1">
      <PanelHead
        title="房间聊天"
        meta={`${chat.length} 条`}
        actions={
          <GlassButton size="sm" onClick={() => clearChat()} disabled={chat.length === 0}>
            清空
          </GlassButton>
        }
      />
      <div ref={scroller} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-2">
        {chat.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-[11px] text-[var(--text-faint)]">还没有消息，打个招呼吧</div>
        ) : (
          chat.map((message) => <MessageRow key={message.id} message={message} />)
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-[var(--hairline)] px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <GlassInput
            size="sm"
            className="w-full"
            aria-label="聊天消息"
            placeholder={connected ? '发消息给房间…' : '链路就绪后才能发消息'}
            value={draft}
            onValueChange={setDraft}
            onKeyDown={(event) => {
              if (event.key === 'Enter') send()
            }}
          />
        </div>
        <GlassButton
          size="sm"
          className="w-8 shrink-0 !px-0"
          aria-label="发送"
          icon={<HugeiconsIcon icon={SentIcon} />}
          disabled={!draft.trim() || !connected}
          onClick={send}
        />
      </div>
    </Panel>
  )
}

function MessageRow({ message }: { message: ChatMessage }) {
  return (
    <div className="flex gap-2.5">
      <Avatar initial={message.initial} color={message.color} avatar={message.avatar} size="xs" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[11.5px] font-semibold">{message.author}</span>
          <span className="font-mono text-[9.5px] text-[var(--text-faint)]">{message.time}</span>
          {message.self ? <Chip>{message.pending ? '发送中' : '我'}</Chip> : null}
        </div>
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--text-soft)]">{message.text}</p>
      </div>
    </div>
  )
}

function RulesPanel() {
  const session = useStore(app, (state) => state.session)
  if (!session) return null

  const { room, isHost } = session
  const change = (patch: { locked?: boolean; voice?: boolean }) => void updateRoom(patch)

  return (
    <Panel>
      <PanelHead title="房间规则" meta={isHost ? '房主可改' : '仅房主可改'} />
      <div className="flex flex-col gap-3 px-5 pb-4">
        <Switch
          size="sm"
          label="允许中途加入"
          description="关掉后房间上锁，只有房主的好友能进"
          checked={!room.locked}
          disabled={!isHost}
          onChange={(next) => change({ locked: !next })}
        />
        <Switch
          size="sm"
          label="仅好友可加入"
          description="凭房间码也进不来，除非你是房主的好友"
          checked={room.locked}
          disabled={!isHost}
          onChange={(next) => change({ locked: next })}
        />
        <Switch
          size="sm"
          label="房间语音"
          description="进入房间后自动加入语音频道"
          checked={room.voice}
          disabled={!isHost}
          onChange={(next) => change({ voice: next })}
        />
        <Divider />
        <div className="flex items-center gap-2 text-[10.5px] text-[var(--text-faint)]">
          <HugeiconsIcon icon={Shield01Icon} className="size-3.5" />
          流量端到端加密，中继只转发密文、不落盘
        </div>
      </div>
    </Panel>
  )
}

function MemberRow({ member }: { member: Member }) {
  const speaking = member.voice === 'speaking'
  return (
    <div className={`flex items-center gap-2.5 rounded-2xl px-3 py-2 transition-colors hover:bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)] ${member.online ? '' : 'opacity-50'}`}>
      <span className="relative">
        <Avatar initial={initialOf(member.name)} color={member.color} avatar={member.avatar} size="sm" ring={speaking} />
        {speaking ? (
          <span className="absolute -right-1.5 -bottom-1 grid size-3.5 place-items-center rounded-full bg-emerald-500">
            <span className="size-1.5 rounded-full bg-white" />
          </span>
        ) : null}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12px] font-semibold">{member.name}</span>
          {member.role === 'host' ? <Chip tone="brand">房主</Chip> : null}
        </div>
        <p className="truncate font-mono text-[9.5px] text-[var(--text-faint)]">{member.device}</p>
      </div>
      <div className="flex items-center gap-1.5">
        {member.self ? (
          <span className="text-[10px] text-[var(--text-faint)]">本机</span>
        ) : member.online ? (
          <>
            <PingBars ping={member.ping || 999} />
            <span className="w-7 text-right font-mono text-[10px] text-[var(--text-faint)]">{member.ping ? `${member.ping}ms` : '—'}</span>
          </>
        ) : (
          <span className="text-[10px] text-[var(--text-faint)]">离线</span>
        )}
        <HugeiconsIcon
          icon={member.voice === 'muted' ? MicOff01Icon : Mic01Icon}
          className={member.voice === 'muted' ? 'size-3.5 text-rose-400' : 'size-3.5 text-emerald-400'}
        />
      </div>
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[10.5px] text-[var(--text-faint)]">{label}</span>
      <span className="truncate font-mono text-[10.5px] text-[var(--text-soft)]">{value}</span>
    </div>
  )
}

function Stat({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="text-[9.5px] tracking-[0.12em] text-[var(--text-faint)] uppercase">{label}</p>
      <p className={mono ? 'mt-0.5 font-mono text-[11.5px] font-medium' : 'mt-0.5 text-[11.5px] font-medium'}>{value}</p>
    </div>
  )
}
