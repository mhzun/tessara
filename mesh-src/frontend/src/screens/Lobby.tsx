import {
  ArrowRight01Icon,
  Copy01Icon,
  FilterIcon,
  GameController01Icon,
  Link01Icon,
  LockIcon,
  PlusSignIcon,
  RefreshIcon,
  UserAdd01Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useMemo, useState } from 'react'

import { GlassActionButton, GlassButton, GlassButtonGroup, GlassButtonGroupItem, GlassCard, GlassTabs } from '@/components/liquid-glass'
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
import {
  GlassMenu,
  GlassMenuCheckboxItem,
  GlassMenuContent,
  GlassMenuGroup,
  GlassMenuLabel,
  GlassMenuRadioGroup,
  GlassMenuRadioItem,
  GlassMenuSeparator,
  GlassMenuTrigger,
} from '@/components/liquid-glass/glass-menu'
import { toast } from '@/components/liquid-glass/glass-toast'

import { addFriend, copyText, createRoom, inviteFriend, joinRoom, navigate, refreshRooms } from '@/core/actions'
import { formatRoomInput } from '@/core/api'
import { initialOf } from '@/core/profile'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { useInputValue } from '@/core/useInputValue'
import { gameById, pingTone, prettyCode } from '@/data/catalog'
import type { Friend, Room } from '@/data/types'
import { linkLabel } from '../app/labels'
import { Avatar, Chip, Eyebrow, GameTile, Panel, PanelHead, PingBars, Sparkline, StatusDot } from '../app/ui'

type Filter = 'all' | 'friends' | 'direct' | 'recent'

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'friends', label: '好友' },
  { value: 'direct', label: '可直连' },
  { value: 'recent', label: '最近' },
]

export function Lobby() {
  const [code, setCode, codeRef] = useInputValue('')
  const [filter, setFilter] = useState<Filter>('all')
  const [onlyVoice, setOnlyVoice] = useState(false)
  const [sort, setSort] = useState<'ping' | 'players' | 'new'>('ping')
  const [friendCode, setFriendCode, friendCodeRef] = useInputValue('')
  const [friendOpen, setFriendOpen] = useState(false)

  const rooms = useStore(app, (state) => state.rooms)
  const loading = useStore(app, (state) => state.roomsLoading)
  const roomsError = useStore(app, (state) => state.roomsError)
  const socialError = useStore(app, (state) => state.socialError)
  const lobbyGame = useStore(app, (state) => state.lobbyGame)
  const friends = useStore(app, (state) => state.friends)
  const notices = useStore(app, (state) => state.notices)
  const stats = useStore(app, (state) => state.stats)
  const recent = useStore(app, (state) => state.prefs.recentCodes)
  const showPing = useStore(app, (state) => state.prefs.showPing)
  const profile = useStore(app, (state) => state.profile)
  const backend = useStore(app, (state) => state.backend)
  const session = useStore(app, (state) => state.session)
  const meters = useStore(app, (state) => state.meters)

  const friendIds = useMemo(() => new Set(friends.map((friend) => friend.id)), [friends])

  // 每次回到大厅都拉一次列表（后台另有 30 秒轮询）。
  useEffect(() => {
    void refreshRooms(true)
  }, [])

  const visible = useMemo(() => {
    let list = [...rooms]
    if (lobbyGame) list = list.filter((room) => room.game === lobbyGame)
    if (filter === 'friends') list = list.filter((room) => friendIds.has(room.hostId))
    if (filter === 'direct') list = list.filter((room) => room.mode === 'p2p')
    if (filter === 'recent') list = list.filter((room) => recent.includes(room.code))
    if (onlyVoice) list = list.filter((room) => room.voice)
    list.sort((a, b) => {
      if (sort === 'players') return b.players - a.players
      if (sort === 'new') return b.createdAt - a.createdAt
      return (a.ping || 9999) - (b.ping || 9999)
    })
    return list
  }, [rooms, lobbyGame, filter, onlyVoice, sort, friendIds, recent])

  const refresh = async () => {
    await refreshRooms()
    if (app.get().backend.reachable) toast.success('房间列表已更新', { description: `${app.get().rooms.length} 个房间 · ${app.get().stats.online} 人在线` })
  }

  const submitFriend = async () => {
    const ok = await addFriend(friendCodeRef.current)
    if (ok) {
      setFriendCode('')
      setFriendOpen(false)
    }
  }

  const connected = session?.link.phase === 'ready'
  const latency = connected ? session.rtt : backend.latency
  const history = session && session.throughput.down.length > 2 ? session.throughput.down : backend.history

  return (
    <div className="grid min-h-0 min-w-[1024px] flex-1 grid-cols-[minmax(0,1fr)_336px] gap-3 px-3 pt-4 pb-3">
      {/* ── 主列 ───────────────────────────────────────────────────────── */}
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1 [&>*]:shrink-0">
        <section className="px-1">
          <div className="flex flex-wrap items-center gap-2">
            <Chip tone="brand">房间码联机</Chip>
            <span className="text-[11px] text-[var(--text-faint)]">
              {connected
                ? `已连接 · ${linkLabel(session.link)} · 延迟 ${session.rtt} ms`
                : backend.reachable
                  ? `后端就绪 · 延迟 ${backend.latency} ms`
                  : '后端不可达 · 检查网络或稍后重试'}
            </span>
          </div>

          <h1 className="mt-3 max-w-[620px] text-[34px] leading-[1.1] font-semibold tracking-[-0.035em] text-[var(--text-strong)]">
            把朋友的电脑，
            <span className="text-shimmer">拉进同一个局域网</span>
          </h1>
          <p className="mt-2 max-w-[560px] text-[13px] leading-relaxed text-[var(--text-soft)]">
            输入房间码即可加入。Tessara 会自动建立端到端加密的链路，把语音和端口转发接到对端，
            让只支持局域网的游戏也能像坐在同一张桌子前那样联机。
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <GlassInput
              size="lg"
              aria-label="房间码"
              placeholder="ABCD-EFGH-IJKL-MNOP"
              value={code}
              onValueChange={(next) => setCode(formatRoomInput(next))}
              start={<HugeiconsIcon icon={Link01Icon} />}
              inputClassName="font-mono tracking-[0.12em] uppercase"
              className="w-[300px]"
              clearLabel="清空房间码"
              onKeyDown={(event) => {
                if (event.key === 'Enter') void joinRoom(codeRef.current)
              }}
            />
            <GlassButton
              size="lg"
              material="tinted"
              className="bg-[#5b6cff] text-white"
              onClick={() => void joinRoom(codeRef.current)}
              icon={<HugeiconsIcon icon={ArrowRight01Icon} />}
            >
              加入房间
            </GlassButton>
            <GlassActionButton
              size="lg"
              pendingLabel="正在创建"
              successLabel="房间已就绪"
              onAction={async () => {
                await createRoom()
              }}
            >
              创建房间
            </GlassActionButton>
            <span className="ml-1 flex items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
              <HugeiconsIcon icon={PlusSignIcon} className="size-3.5" />
              创建后会立刻生成房间码
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-faint)]">
            {recent.length > 0 ? (
              <>
                <span>最近加入</span>
                {recent.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setCode(item)}
                    className="press rounded-full border border-[var(--panel-border)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-soft)] hover:bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)]"
                  >
                    {item}
                  </button>
                ))}
                <span className="mx-1 opacity-30">·</span>
              </>
            ) : null}
            <span>
              {stats.online} 人在线 · {stats.rooms} 个房间{stats.avgPing > 0 ? ` · 房主平均延迟 ${stats.avgPing} ms` : ''}
            </span>
          </div>
        </section>

        <Panel className="flex-1">
          <PanelHead
            title="在线房间"
            meta={`${visible.length} / ${rooms.length} 个房间`}
            actions={
              <GlassMenu>
                <GlassButtonGroup aria-label="房间列表操作" size="md">
                  <GlassMenuTrigger asChild>
                    <GlassButtonGroupItem aria-label="筛选与排序" reveal="筛选">
                      <HugeiconsIcon icon={FilterIcon} />
                    </GlassButtonGroupItem>
                  </GlassMenuTrigger>
                  <GlassButtonGroupItem aria-label="刷新房间列表" reveal="刷新" onClick={() => void refresh()} disabled={loading}>
                    <HugeiconsIcon icon={RefreshIcon} className={loading ? 'animate-spin' : undefined} />
                  </GlassButtonGroupItem>
                </GlassButtonGroup>
                <GlassMenuContent align="end" className="w-60">
                  <GlassMenuGroup>
                    <GlassMenuLabel>只看</GlassMenuLabel>
                    <GlassMenuCheckboxItem value="voice" checked={onlyVoice} onCheckedChange={setOnlyVoice} closeOnSelect={false}>
                      已开语音
                    </GlassMenuCheckboxItem>
                  </GlassMenuGroup>
                  <GlassMenuSeparator />
                  <GlassMenuGroup>
                    <GlassMenuLabel>排序</GlassMenuLabel>
                    <GlassMenuRadioGroup value={sort} onValueChange={(next) => setSort(next as typeof sort)}>
                      <GlassMenuRadioItem value="ping">延迟最低</GlassMenuRadioItem>
                      <GlassMenuRadioItem value="players">人数最多</GlassMenuRadioItem>
                      <GlassMenuRadioItem value="new">最新创建</GlassMenuRadioItem>
                    </GlassMenuRadioGroup>
                  </GlassMenuGroup>
                </GlassMenuContent>
              </GlassMenu>
            }
          />

          <div className="flex shrink-0 items-center gap-3 px-5 pb-3">
            <GlassTabs aria-label="房间筛选" size="md" value={filter} onValueChange={(next) => setFilter(next as Filter)} options={FILTERS} />
            {lobbyGame ? (
              <button
                type="button"
                onClick={() => app.set({ lobbyGame: null })}
                className="press inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--panel-border)] px-2.5 text-[11px] text-[var(--text-soft)]"
              >
                游戏：{gameById(lobbyGame).name}
                <span className="opacity-60">×</span>
              </button>
            ) : null}
            <span className="ml-auto flex items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
              <StatusDot tone={backend.reachable ? 'good' : 'bad'} pulse={backend.reachable} />
              {backend.reachable ? '每 30 秒同步' : '后端不可达'}
            </span>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {visible.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 py-10 text-center">
                <HugeiconsIcon icon={GameController01Icon} className="size-7 text-[var(--text-faint)]" />
                <p className="text-[13px] font-medium">
                  {roomsError ? '房间列表不可用' : rooms.length === 0 ? '现在没有房间' : '没有符合条件的房间'}
                </p>
                <p className="text-[11px] text-[var(--text-faint)]">
                  {roomsError ?? (rooms.length === 0 ? '创建一个房间，把房间码发给朋友' : '换个筛选条件，或者自己创建一个')}
                </p>
              </div>
            ) : (
              visible.map((room) => (
                <RoomRow key={room.code} room={room} showPing={showPing} isFriend={friendIds.has(room.hostId)} isMine={room.hostId === profile.id} onJoin={() => void joinRoom(room.code)} />
              ))
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between border-t border-[var(--hairline)] px-5 py-2.5">
            <span className="text-[11px] text-[var(--text-faint)]">一个房间最多两台设备 · 上锁的房间要先加房主好友</span>
            <button
              type="button"
              className="press inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-soft)] hover:text-[var(--text-strong)]"
              onClick={() => void createRoom()}
            >
              自己创建一个
              <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
            </button>
          </div>
        </Panel>
      </div>

      {/* ── 右栏 ───────────────────────────────────────────────────────── */}
      <aside className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1 [&>*]:shrink-0">
        <GlassCard className="p-4">
          <div className="flex items-center justify-between gap-2">
            <Eyebrow>我的网络</Eyebrow>
            <Chip tone={connected ? (session.link.path === 'P2P' ? 'good' : 'quiet') : 'quiet'}>
              {connected ? linkLabel(session.link) : session ? '连接中' : '未连接'}
            </Chip>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-[28px] leading-none font-semibold tracking-tight text-[var(--text-strong)]">{latency || '—'}</span>
            <span className="text-[12px] font-medium text-[var(--text-soft)]">ms</span>
            <span className="ml-auto text-[11px] text-[var(--text-faint)]">{connected ? '链路 RTT' : '后端延迟'}</span>
          </div>
          <Sparkline data={history.length > 1 ? history : [0, 0]} color={connected ? '#34d399' : '#8b7bff'} height={46} className="mt-2" />
          <div className="mt-2 grid grid-cols-3 gap-2 border-t border-[var(--hairline)] pt-2.5">
            <Metric label="NAT" value="未知" />
            <Metric label="上行" value={connected ? String(meters.up) : '—'} unit="kbps" />
            <Metric label="下行" value={connected ? String(meters.down) : '—'} unit="kbps" />
          </div>
        </GlassCard>

        <Panel className="flex-1">
          <PanelHead
            title="在线好友"
            meta={`${friends.filter((friend) => friend.status !== 'offline').length} / ${friends.length}`}
            actions={
              <GlassDialog open={friendOpen} onOpenChange={setFriendOpen}>
                <GlassDialogTrigger size="sm" icon={<HugeiconsIcon icon={UserAdd01Icon} />}>
                  添加
                </GlassDialogTrigger>
                <GlassDialogContent>
                  <GlassDialogTitle>添加好友</GlassDialogTitle>
                  <GlassDialogDescription>输入对方的 8 位好友码。好友码在对方的「设置 → 个人资料」里。</GlassDialogDescription>
                  <form
                    method="dialog"
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void submitFriend()
                    }}
                  >
                    <div className="flex flex-col gap-1.5">
                      <span className="px-1 text-[12px] font-medium opacity-70">对方的好友码</span>
                      <GlassInput
                        size="md"
                        aria-label="好友码"
                        placeholder="K3M9-P2X7"
                        value={friendCode}
                        onValueChange={(next) => setFriendCode(next.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
                        inputClassName="font-mono tracking-[0.18em] uppercase"
                        className="w-full"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-2xl border border-current/10 px-3 py-2">
                      <span className="text-[11.5px] opacity-70">我的好友码</span>
                      <button
                        type="button"
                        className="press inline-flex items-center gap-1.5 font-mono text-[12px] font-semibold"
                        onClick={() => void copyText(profile.id, '好友码')}
                      >
                        {prettyCode(profile.id)}
                        <HugeiconsIcon icon={Copy01Icon} className="size-3.5 opacity-60" />
                      </button>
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
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {friends.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                <HugeiconsIcon icon={UserGroupIcon} className="size-6 text-[var(--text-faint)]" />
                <p className="text-[12px] font-medium">{socialError ? '好友不可用' : '还没有好友'}</p>
                <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                  {socialError ?? `把你的好友码 ${prettyCode(profile.id)} 发给朋友，或者用他的好友码添加。`}
                </p>
              </div>
            ) : (
              friends.map((friend) => <FriendRow key={friend.id} friend={friend} onInvite={() => void inviteFriend(friend.id, friend.name)} />)
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHead title="房间动态" meta={notices.length > 0 ? `${notices.length} 条` : '实时'} />
          <div className="flex flex-col gap-3 px-5 pb-4">
            {notices.length === 0 ? (
              <p className="text-[11px] leading-relaxed text-[var(--text-faint)]">邀请、对端进出房间与网络波动会出现在这里。</p>
            ) : (
              notices.slice(0, 3).map((notice) => <FeedItem key={notice.id} tone={notice.tone} title={notice.title} detail={`${notice.detail} · ${notice.time}`} />)
            )}
            <button
              type="button"
              className="press mt-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-[var(--panel-border)] text-[11px] font-medium text-[var(--text-soft)] hover:bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)]"
              onClick={() => navigate('tunnel')}
            >
              查看链路诊断
              <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
            </button>
          </div>
        </Panel>
      </aside>
    </div>
  )
}

function Metric({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div>
      <p className="text-[9.5px] tracking-[0.12em] text-[var(--text-faint)] uppercase">{label}</p>
      <p className="mt-0.5 text-[12px] font-semibold text-[var(--text-strong)]">
        {value}
        {unit ? <span className="ml-0.5 text-[9px] font-medium text-[var(--text-faint)]">{unit}</span> : null}
      </p>
    </div>
  )
}

function FeedItem({ tone, title, detail }: { tone: 'good' | 'warn' | 'bad' | 'idle'; title: string; detail: string }) {
  return (
    <div className="flex gap-2.5">
      <span className="mt-1.5">
        <StatusDot tone={tone} />
      </span>
      <div className="min-w-0">
        <p className="text-[11.5px] leading-snug font-medium">{title}</p>
        <p className="mt-0.5 text-[10.5px] text-[var(--text-faint)]">{detail}</p>
      </div>
    </div>
  )
}

function FriendRow({ friend, onInvite }: { friend: Friend; onInvite: () => void }) {
  const offline = friend.status === 'offline'
  return (
    <div className="flex items-center gap-2.5 rounded-2xl px-3 py-2 transition-colors hover:bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)]">
      <Avatar initial={initialOf(friend.name)} color={friend.color} avatar={friend.avatar} size="sm" dim={offline} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12px] font-semibold">{friend.name}</span>
          {friend.status === 'in-room' ? <Chip tone="good">房间中</Chip> : null}
        </div>
        <p className="truncate text-[10.5px] text-[var(--text-faint)]">{friend.detail}</p>
      </div>
      {!offline ? (
        <button
          type="button"
          aria-label={`邀请 ${friend.name}`}
          onClick={onInvite}
          className="press grid size-7 place-items-center rounded-full border border-[var(--panel-border)] text-[var(--text-soft)] hover:bg-[color-mix(in_srgb,var(--text-strong)_7%,transparent)]"
        >
          <HugeiconsIcon icon={PlusSignIcon} className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}

function RoomRow({
  room,
  showPing,
  isFriend,
  isMine,
  onJoin,
}: {
  room: Room
  showPing: boolean
  isFriend: boolean
  isMine: boolean
  onJoin: () => void
}) {
  const game = gameById(room.game)
  const locked = room.locked && !isFriend && !isMine
  return (
    <div className="group flex items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors hover:bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)]">
      <GameTile from={game.from} to={game.to} label={game.short} size={38} />

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-semibold text-[var(--text-strong)]">{room.name}</span>
          {room.locked ? <HugeiconsIcon icon={LockIcon} className="size-3 shrink-0 text-[var(--text-faint)]" /> : null}
          <Chip tone={room.mode === 'p2p' ? 'good' : 'quiet'}>{room.mode === 'p2p' ? '直连' : '中继'}</Chip>
          {room.voice ? <Chip tone="brand">语音</Chip> : null}
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[10.5px] text-[var(--text-faint)]">
          <span className="font-mono text-[10px] tracking-wider text-[var(--text-soft)]">{room.code}</span>
          <span className="opacity-40">·</span>
          <span className="truncate">{game.name}</span>
          <span className="opacity-40">·</span>
          <span className="inline-flex min-w-0 items-center gap-1">
            <Avatar initial={initialOf(room.host || '?')} color={room.hostColor} avatar={room.hostAvatar} size="xs" />
            <span className="truncate">{room.host}</span>
          </span>
          <span className="opacity-40">·</span>
          <span>{room.region}</span>
          {room.note ? (
            <>
              <span className="opacity-40">·</span>
              <span className="truncate opacity-80">{room.note}</span>
            </>
          ) : null}
        </div>
      </div>

      {showPing ? (
        <div className="hidden items-center gap-2 sm:flex">
          <PingBars ping={room.ping || 999} />
          <span
            className="w-9 text-right font-mono text-[10.5px]"
            style={{ color: room.ping > 0 ? (pingTone(room.ping) === 'good' ? '#34d399' : pingTone(room.ping) === 'ok' ? '#fbbf24' : '#f87171') : 'var(--text-faint)' }}
          >
            {room.ping > 0 ? `${room.ping}ms` : '—'}
          </span>
        </div>
      ) : null}

      <div className="flex w-12 items-center gap-1 text-[11px] text-[var(--text-soft)]">
        <HugeiconsIcon icon={UserGroupIcon} className="size-3.5 opacity-60" />
        <span className="font-mono">
          {room.players}
          <span className="text-[var(--text-faint)]">/{room.max}</span>
        </span>
      </div>

      <GlassButton
        size="sm"
        material={locked ? 'clear' : 'tinted'}
        className={locked ? undefined : 'bg-[#5b6cff] text-white'}
        onClick={onJoin}
        icon={locked ? undefined : <HugeiconsIcon icon={ArrowRight01Icon} />}
      >
        {isMine ? '进入' : locked ? '申请' : '加入'}
      </GlassButton>
    </div>
  )
}
