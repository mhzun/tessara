import {
  ArrowRight01Icon,
  Camera01Icon,
  Copy01Icon,
  Delete02Icon,
  FilterIcon,
  GameController01Icon,
  Link01Icon,
  LockIcon,
  PlusSignIcon,
  QrCodeIcon,
  RefreshIcon,
  SparklesIcon,
  UserAdd01Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { linkLabel } from '@/app/labels'
import { GlassButton } from '@/components/liquid-glass'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { toast } from '@/components/liquid-glass/glass-toast'
import { Switch } from '@/components/liquid-glass/controls/Switch'

import {
  addFriend,
  copyText,
  createRoom,
  extractRoomCode,
  inviteFriend,
  joinRoom,
  navigate,
  refreshRooms,
  removeFriend,
  setPref,
} from '@/core/actions'
import { normalizeRoom } from '@/core/api'
import { initialOf } from '@/core/profile'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { useInputValue } from '@/core/useInputValue'
import { PING_TONE_COLOR, clockTime, gameById, pingTone, prettyCode } from '@/data/catalog'
import type { Room } from '@/data/types'
import { desktop } from '@/desktop/bridge'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/device'

import { CodeInput } from '../app/CodeInput'
import { Sheet } from '../app/Sheet'
import {
  Avatar,
  Card,
  CardHead,
  Chip,
  ChipButton,
  ChipRow,
  Divider,
  Eyebrow,
  GameTile,
  IconButton,
  ListRow,
  PingBars,
  Section,
  Sparkline,
  StatusDot,
} from '../app/ui'

type Filter = 'all' | 'friends' | 'direct' | 'voice'
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'friends', label: '好友' },
  { value: 'direct', label: '可直连' },
  { value: 'voice', label: '已开语音' },
]

type Sort = 'ping' | 'players' | 'new'
const SORTS: { value: Sort; label: string; detail: string }[] = [
  { value: 'ping', label: '延迟最低', detail: '延迟低的房间排在前面' },
  { value: 'players', label: '人数最多', detail: '人多的排在前面，满员房间进不去' },
  { value: 'new', label: '最新创建', detail: '按房间创建时间，最新的在前' },
]

/** 安卓壳用原生相机扫码；浏览器只有带条码识别（实验特性）时才显示扫码入口。 */
const NATIVE_SCAN = desktop.platform === 'android'
const CAN_SCAN = NATIVE_SCAN || (typeof window !== 'undefined' && 'BarcodeDetector' in window)

/** 这台设备与某个房间的关系：自己的房间 / 仅好友可加入 / 直接可进。 */
type Relation = 'mine' | 'locked' | 'open'

export function Lobby() {
  const [code, setCode, codeRef] = useInputValue('')
  const [invalid, setInvalid] = useState(false)
  const [joining, setJoining] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>('ping')
  const [selectedCode, setSelectedCode] = useState<string | null>(null)
  const [sortOpen, setSortOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  const [friendOpen, setFriendOpen] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [friendCode, setFriendCode, friendCodeRef] = useInputValue('')
  const [adding, setAdding] = useState(false)

  const rooms = useStore(app, (state) => state.rooms)
  const loading = useStore(app, (state) => state.roomsLoading)
  const roomsError = useStore(app, (state) => state.roomsError)
  const socialError = useStore(app, (state) => state.socialError)
  const lobbyGame = useStore(app, (state) => state.lobbyGame)
  const friends = useStore(app, (state) => state.friends)
  const invites = useStore(app, (state) => state.invites)
  const stats = useStore(app, (state) => state.stats)
  const profile = useStore(app, (state) => state.profile)
  const backend = useStore(app, (state) => state.backend)
  const session = useStore(app, (state) => state.session)
  const recent = useStore(app, (state) => state.prefs.recentCodes)
  const defaultFriendsOnly = useStore(app, (state) => state.prefs.defaultFriendsOnly)
  const defaultVoice = useStore(app, (state) => state.prefs.defaultVoice)
  const copyCodeOnCreate = useStore(app, (state) => state.prefs.copyCodeOnCreate)

  // 每次回到大厅都拉一次列表（后台另有 30 秒轮询）。
  useEffect(() => {
    void refreshRooms(true)
  }, [])

  const friendIds = useMemo(() => new Set(friends.map((friend) => friend.id)), [friends])

  const visible = useMemo(() => {
    let list = [...rooms]
    if (lobbyGame) list = list.filter((room) => room.game === lobbyGame)
    if (filter === 'friends') list = list.filter((room) => friendIds.has(room.hostId))
    if (filter === 'direct') list = list.filter((room) => room.mode === 'p2p')
    if (filter === 'voice') list = list.filter((room) => room.voice)
    list.sort((a, b) => {
      if (sort === 'players') return b.players - a.players
      if (sort === 'new') return b.createdAt - a.createdAt
      return (a.ping || 9999) - (b.ping || 9999)
    })
    return list
  }, [rooms, lobbyGame, filter, sort, friendIds])

  // 详情面板按房间码跟着列表走：列表每 30 秒刷新一次，面板里看到的始终是当前那份。
  const selected = useMemo(() => rooms.find((room) => room.code === selectedCode) ?? null, [rooms, selectedCode])
  const friend = useMemo(() => friends.find((item) => item.id === friendOpen) ?? null, [friends, friendOpen])

  const relation = (room: Room): Relation =>
    room.hostId === profile.id ? 'mine' : room.locked && !friendIds.has(room.hostId) ? 'locked' : 'open'
  const selectedRelation = selected ? relation(selected) : 'open'

  const canJoin = normalizeRoom(code) !== null
  const showInvalid = invalid || (code.length === 16 && !canJoin)

  const submitCode = async () => {
    if (joining) return
    const raw = codeRef.current
    if (!normalizeRoom(raw)) {
      haptic('warning')
      setInvalid(true)
      toast.error('房间码不完整', { description: '房间码是 4 段 × 4 位字符，例如 ABCD-EFGH-IJKL-MNOP' })
      return
    }
    setInvalid(false)
    haptic('success')
    setJoining(true)
    await joinRoom(raw)
    setJoining(false)
  }

  const create = async () => {
    if (creating) return
    setCreating(true)
    const ok = await createRoom()
    setCreating(false)
    if (ok) setCreateOpen(false)
  }

  const refresh = async () => {
    if (loading) return
    haptic('light')
    await refreshRooms()
    const state = app.get()
    if (state.backend.reachable) {
      toast.success('房间列表已更新', { description: `${state.rooms.length} 个房间 · ${state.stats.online} 人在线` })
    }
  }

  const submitFriend = async () => {
    if (adding) return
    setAdding(true)
    const ok = await addFriend(friendCodeRef.current)
    setAdding(false)
    if (ok) {
      setFriendCode('')
      setAddOpen(false)
    }
  }

  const onScan = useCallback(
    (scanned: string) => {
      setScanOpen(false)
      setCode(scanned.replace(/-/g, ''))
      void joinRoom(scanned)
    },
    [setCode],
  )

  const connected = session !== null && session.link.phase === 'ready'
  const latency = connected && session ? session.rtt : backend.latency
  const history = session && session.throughput.down.length > 2 ? session.throughput.down : backend.history
  const onlineFriends = friends.filter((item) => item.status !== 'offline').length

  return (
    <div className="page px-4 md:px-6">
      <div className="flex flex-col gap-5 pt-1 pb-[var(--page-bottom)]">
        <div className="md:grid md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:items-start md:gap-5">
          {/* ── 左列 ───────────────────────────────────────────────── */}
          <div className="flex flex-col gap-5">
            <section>
              <div className="flex flex-wrap items-center gap-2">
                <Chip tone="brand">房间码联机</Chip>
                <span className="text-[11px] text-[var(--text-faint)]">
                  {connected && session
                    ? `已连接 · ${linkLabel(session.link)} · 延迟 ${session.rtt} ms`
                    : backend.reachable
                      ? `后端就绪 · 延迟 ${backend.latency} ms`
                      : '后端不可达 · 检查网络或稍后重试'}
                </span>
              </div>
              <h1 className="mt-2.5 text-[27px] leading-[1.15] font-semibold tracking-[-0.035em] text-[var(--text-strong)] sm:text-[30px]">
                把手机拉进
                <br className="sm:hidden" />
                <span className="text-shimmer">同一个局域网</span>
              </h1>
              <p className="mt-2 max-w-[440px] text-[12.5px] leading-relaxed text-[var(--text-soft)]">
                输入 16 位房间码即可加入。Tessara 会自动建立端到端加密的链路，把语音和端口转发接到对端，让只支持局域网的游戏也能像坐在同一张桌子前那样联机。
              </p>
            </section>

            {/* ── 房间码 ─────────────────────────────────────────────── */}
            <Card className="p-4">
              <div className="flex items-center justify-between">
                <Eyebrow>加入房间</Eyebrow>
                <span className="flex items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
                  <StatusDot tone={backend.reachable ? 'good' : 'bad'} pulse={backend.reachable} />
                  {backend.reachable ? '每 30 秒同步' : '后端不可达'}
                </span>
              </div>

              <div className="mt-3">
                <CodeInput
                  value={code}
                  onChange={(next) => {
                    setInvalid(false)
                    setCode(next)
                  }}
                  onSubmit={() => void submitCode()}
                  invalid={showInvalid}
                />
              </div>

              <div className="mt-3 flex items-center gap-2">
                <GlassButton
                  size="lg"
                  material="tinted"
                  className="flex-1 bg-[#5b6cff] text-white"
                  onClick={() => void submitCode()}
                  disabled={!canJoin || joining}
                >
                  加入房间
                </GlassButton>
                {CAN_SCAN ? (
                  <IconButton
                    label="扫码加入"
                    onClick={() => {
                      haptic('light')
                      if (!NATIVE_SCAN) {
                        setScanOpen(true)
                        return
                      }
                      void desktop.scanQr().then((text) => {
                        const code = extractRoomCode(text)
                        if (!code) {
                          if (text) toast.error('没识别出房间码', { description: '二维码里要包含 16 位房间码' })
                          return
                        }
                        onScan(code)
                      })
                    }}
                  >
                    <HugeiconsIcon icon={QrCodeIcon} />
                  </IconButton>
                ) : null}
              </div>

              {recent.length > 0 ? (
                <div className="mt-3 flex items-center gap-2">
                  <span className="text-[11px] text-[var(--text-faint)]">最近</span>
                  <div className="strip -mx-0 gap-1.5 px-0">
                    {recent.map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() => {
                          haptic('light')
                          void joinRoom(item)
                        }}
                        className="tap rounded-full border border-[var(--panel-border)] px-2.5 py-1 font-mono text-[11px] tracking-[0.08em] text-[var(--text-soft)]"
                      >
                        {prettyCode(item)}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </Card>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  haptic('light')
                  setCreateOpen(true)
                }}
                className="tap flex h-12 w-full items-center justify-center gap-2 rounded-[18px] border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)] text-[14.5px] font-semibold text-[var(--text-strong)]"
              >
                <HugeiconsIcon icon={PlusSignIcon} className="size-[18px] text-[var(--text-soft)]" />
                创建房间
              </button>
              <p className="px-1 text-center text-[10.5px] text-[var(--text-faint)]">
                {copyCodeOnCreate ? '创建后会立刻生成房间码，并复制到剪贴板' : '创建后会立刻生成房间码'}
              </p>
            </div>

            {/* ── 邀请 ───────────────────────────────────────────────── */}
            {invites.length > 0 ? (
              <Section title="邀请" meta={`${invites.length} 条`}>
                <Card className="overflow-hidden">
                  {invites.map((invite, index) => (
                    <div key={invite.id}>
                      {index > 0 ? <Divider className="ml-[64px]" /> : null}
                      <ListRow
                        leading={<Avatar initial={initialOf(invite.fromName)} color={invite.fromColor} avatar={invite.fromAvatar} size="md" />}
                        title={`${invite.fromName} 邀请你加入「${invite.roomName}」`}
                        detail={`${prettyCode(invite.room)} · ${gameById(invite.game).name} · ${clockTime(new Date(invite.at))}`}
                        trailing={<HugeiconsIcon icon={ArrowRight01Icon} className="size-4 text-[var(--text-faint)]" />}
                        onClick={() => {
                          haptic('light')
                          void joinRoom(invite.room)
                        }}
                      />
                    </div>
                  ))}
                </Card>
              </Section>
            ) : null}

            {/* ── 房间 ───────────────────────────────────────────────── */}
            <Section
              title="在线房间"
              meta={`${visible.length} / ${rooms.length}`}
              action={
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="筛选与排序"
                    onClick={() => setSortOpen(true)}
                    className="tap grid size-8 place-items-center rounded-full border border-[var(--panel-border)] text-[var(--text-soft)]"
                  >
                    <HugeiconsIcon icon={FilterIcon} className="size-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="刷新"
                    onClick={() => void refresh()}
                    className="tap grid size-8 place-items-center rounded-full border border-[var(--panel-border)] text-[var(--text-soft)]"
                  >
                    <HugeiconsIcon icon={RefreshIcon} className={cn('size-4', loading && 'animate-spin')} />
                  </button>
                </div>
              }
            >
              <ChipRow>
                {FILTERS.map((item) => (
                  <ChipButton
                    key={item.value}
                    active={filter === item.value}
                    onClick={() => {
                      haptic('light')
                      setFilter(item.value)
                    }}
                  >
                    {item.label}
                  </ChipButton>
                ))}
                {lobbyGame ? (
                  <button
                    type="button"
                    onClick={() => app.set({ lobbyGame: null })}
                    className="tap inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--panel-border)] px-3.5 text-[12.5px] font-medium whitespace-nowrap text-[var(--text-soft)]"
                  >
                    游戏：{gameById(lobbyGame).name}
                    <span className="opacity-60">×</span>
                  </button>
                ) : null}
              </ChipRow>

              <Card className="overflow-hidden">
                {visible.length === 0 ? (
                  <div className="flex flex-col items-center gap-1 px-6 py-10 text-center">
                    <HugeiconsIcon icon={GameController01Icon} className="mb-1 size-7 text-[var(--text-faint)]" />
                    <p className="text-[13px] font-medium">
                      {roomsError ? '房间列表不可用' : rooms.length === 0 ? '现在没有房间' : '没有符合条件的房间'}
                    </p>
                    <p className="text-[11.5px] text-[var(--text-faint)]">
                      {roomsError || (rooms.length === 0 ? '创建一个房间，把房间码发给朋友' : '换个筛选条件，或者自己创建一个')}
                    </p>
                  </div>
                ) : (
                  visible.map((room, index) => (
                    <div key={room.code}>
                      {index > 0 ? <Divider className="ml-[64px]" /> : null}
                      <RoomRow
                        room={room}
                        onOpen={() => {
                          haptic('light')
                          setSelectedCode(room.code)
                        }}
                        onCopy={() => {
                          haptic('medium')
                          void copyText(prettyCode(room.code), '房间码')
                        }}
                      />
                    </div>
                  ))
                )}
              </Card>

              <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                长按房间卡片可复制房间码 · 一个房间最多两台设备 · 上锁的房间要先加房主好友
              </p>
            </Section>
          </div>

          {/* ── 右列 ─────────────────────────────────────────────────── */}
          <div className="mt-5 flex flex-col gap-5 md:mt-0">
            {/* 网络 */}
            <Card>
              <CardHead
                title="我的网络"
                actions={
                  <Chip tone={connected ? (session.link.path === 'P2P' ? 'good' : 'quiet') : backend.reachable ? 'quiet' : 'bad'}>
                    {connected && session ? linkLabel(session.link) : session ? '连接中' : backend.reachable ? '后端就绪' : '后端不可达'}
                  </Chip>
                }
              />
              <div className="px-4">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[30px] leading-none font-semibold tracking-tight text-[var(--text-strong)]">
                    {latency || '—'}
                  </span>
                  <span className="text-[12px] font-medium text-[var(--text-soft)]">ms</span>
                  <span className="ml-auto text-[11px] text-[var(--text-faint)]">{connected ? '链路 RTT' : '后端延迟'}</span>
                </div>
                <Sparkline data={history.length > 1 ? history : [0, 0]} color={connected ? '#34d399' : '#8b7bff'} height={40} className="mt-2" />
                <div className="mt-2 grid grid-cols-3 gap-2 border-t border-[var(--hairline)] pt-2.5">
                  <Mini label="在线" value={String(stats.online)} unit="人" />
                  <Mini label="房间" value={String(stats.rooms)} unit="个" />
                  <Mini label="平均延迟" value={stats.avgPing > 0 ? String(stats.avgPing) : '—'} unit="ms" />
                </div>
              </div>
              <div className="mt-3 border-t border-[var(--hairline)] px-2 py-1">
                <ListRow
                  dense
                  leading={<HugeiconsIcon icon={SparklesIcon} className="size-[18px] text-[var(--brand)]" />}
                  title="链路诊断"
                  detail={connected && session ? `已连接 · ${linkLabel(session.link)}` : '进入房间后查看链路与端口映射'}
                  chevron
                  onClick={() => {
                    haptic('light')
                    navigate('tunnel')
                  }}
                />
              </div>
            </Card>

            {/* 好友 */}
            <Section
              title="在线好友"
              meta={`${onlineFriends} / ${friends.length}`}
              action={
                <button
                  type="button"
                  onClick={() => {
                    haptic('light')
                    setAddOpen(true)
                  }}
                  className="tap inline-flex items-center gap-1 rounded-full border border-[var(--panel-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-soft)]"
                >
                  <HugeiconsIcon icon={UserAdd01Icon} className="size-3.5" />
                  添加
                </button>
              }
            >
              <Card className="p-2">
                {friends.length === 0 ? (
                  <div className="flex flex-col items-center gap-1 px-4 py-6 text-center">
                    <HugeiconsIcon icon={UserGroupIcon} className="mb-1 size-6 text-[var(--text-faint)]" />
                    <p className="text-[12px] font-medium">{socialError ? '好友不可用' : '还没有好友'}</p>
                    <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                      {socialError || `把你的好友码 ${prettyCode(profile.id)} 发给朋友，或者用他的好友码添加。`}
                    </p>
                  </div>
                ) : (
                  <div className="strip gap-2 px-2 py-1 md:mx-0 md:grid md:grid-cols-4 md:gap-2 md:overflow-visible md:px-0">
                    {friends.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          haptic('light')
                          setFriendOpen(item.id)
                        }}
                        className="tap flex w-[68px] flex-col items-center gap-1.5 rounded-2xl py-2 md:w-full"
                      >
                        <span className="relative">
                          <Avatar initial={item.initial || initialOf(item.name)} color={item.color} avatar={item.avatar} size="md" dim={item.status === 'offline'} />
                          <span
                            className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-[var(--background)]"
                            style={{
                              background:
                                item.status === 'offline' ? 'var(--text-faint)' : item.status === 'in-room' ? '#34d399' : '#7dd3fc',
                            }}
                          />
                        </span>
                        <span className="w-full truncate text-center text-[11px] font-medium text-[var(--text-soft)]">
                          {item.name}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </Card>
            </Section>
          </div>
        </div>
      </div>

      {/* ── 面板 ─────────────────────────────────────────────────────── */}
      <Sheet
        open={Boolean(selected)}
        onClose={() => setSelectedCode(null)}
        title={selected?.name}
        description={
          selected
            ? `${gameById(selected.game).name} · ${selected.region} · ${selected.ping > 0 ? `${selected.ping} ms` : '延迟未知'}`
            : undefined
        }
        footer={
          selected ? (
            <GlassButton
              size="lg"
              material="tinted"
              className="w-full bg-[#5b6cff] text-white"
              onClick={() => {
                haptic('success')
                void joinRoom(selected.code)
              }}
              icon={<HugeiconsIcon icon={ArrowRight01Icon} />}
            >
              {selectedRelation === 'mine'
                ? '进入房间'
                : selectedRelation === 'locked'
                  ? '申请加入'
                  : `加入房间 · ${selected.players}/${selected.max}`}
            </GlassButton>
          ) : null
        }
      >
        {selected ? <RoomDetail room={selected} locked={selectedRelation === 'locked'} /> : null}
      </Sheet>

      <Sheet open={sortOpen} onClose={() => setSortOpen(false)} title="筛选与排序" description="只影响这台设备上的房间列表">
        <div className="flex flex-col gap-1 pb-1">
          {SORTS.map((item) => (
            <ListRow
              key={item.value}
              title={item.label}
              detail={item.detail}
              onClick={() => {
                haptic('light')
                setSort(item.value)
                setSortOpen(false)
              }}
              trailing={
                sort === item.value ? (
                  <span className="grid size-6 place-items-center rounded-full bg-[color-mix(in_srgb,var(--brand)_18%,transparent)] text-[var(--brand)]">
                    <HugeiconsIcon icon={SparklesIcon} className="size-3.5" />
                  </span>
                ) : null
              }
            />
          ))}
          <Divider className="my-1" />
          <div className="px-1 py-2">
            <Switch
              size="md"
              label="只看已开语音的房间"
              description="进房就能说话，不用等房主开麦"
              checked={filter === 'voice'}
              onChange={(next) => setFilter(next ? 'voice' : 'all')}
            />
          </div>
        </div>
      </Sheet>

      <Sheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="创建房间"
        description="房间名与游戏在房间里由房主修改"
        footer={
          <GlassButton
            size="lg"
            material="tinted"
            className="w-full bg-[#5b6cff] text-white"
            onClick={() => void create()}
            disabled={creating}
          >
            {creating ? '正在创建房间' : '创建'}
          </GlassButton>
        }
      >
        <div className="flex flex-col gap-3 pb-1">
          <Switch
            size="md"
            label="仅好友可加入"
            description="上锁的房间要先加房主好友才能进"
            checked={defaultFriendsOnly}
            onChange={(next) => setPref('defaultFriendsOnly', next)}
          />
          <Divider />
          <Switch
            size="md"
            label="开房即开语音"
            description="进入房间后自动启动语音"
            checked={defaultVoice}
            onChange={(next) => setPref('defaultVoice', next)}
          />
        </div>
      </Sheet>

      <ScanSheet open={scanOpen} onClose={() => setScanOpen(false)} onCode={onScan} />

      <Sheet open={Boolean(friend)} onClose={() => setFriendOpen(null)} title={friend?.name} description={friend?.detail}>
        {friend ? (
          <div className="flex flex-col gap-3 pb-1">
            <div className="flex items-center gap-3 rounded-2xl bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] px-3 py-3">
              <Avatar initial={friend.initial || initialOf(friend.name)} color={friend.color} avatar={friend.avatar} size="lg" />
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[13.5px] font-semibold">
                  {friend.name}
                  {friend.status === 'in-room' ? <Chip tone="good">房间中</Chip> : null}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-[var(--text-faint)]">{friend.detail}</p>
              </div>
            </div>
            <GlassButton
              size="lg"
              className="w-full"
              icon={<HugeiconsIcon icon={UserGroupIcon} />}
              onClick={() => {
                haptic('success')
                setFriendOpen(null)
                void inviteFriend(friend.id, friend.name)
              }}
            >
              邀请加入当前房间
            </GlassButton>
            <GlassButton
              size="lg"
              className="w-full"
              icon={<HugeiconsIcon icon={Link01Icon} />}
              onClick={() => {
                haptic('light')
                void copyText(friend.id, '好友码')
              }}
            >
              复制好友码
            </GlassButton>
            <GlassButton
              size="lg"
              className="w-full"
              icon={<HugeiconsIcon icon={Delete02Icon} />}
              onClick={() => {
                haptic('warning')
                setFriendOpen(null)
                void removeFriend(friend.id, friend.name)
              }}
            >
              删除好友
            </GlassButton>
          </div>
        ) : null}
      </Sheet>

      <Sheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="添加好友"
        description="输入对方的 8 位好友码。好友码在对方的「设置 → 个人资料」里。"
      >
        <div className="flex flex-col gap-3 pb-1">
          <GlassInput
            size="lg"
            aria-label="好友码"
            placeholder="K3M9-P2X7"
            value={friendCode}
            onValueChange={(next) => setFriendCode(next.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submitFriend()
            }}
            start={<HugeiconsIcon icon={Link01Icon} />}
            inputClassName="font-mono tracking-[0.18em] uppercase"
            className="w-full"
            clearLabel="清空好友码"
          />
          <div className="flex items-center justify-between rounded-2xl bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] px-3 py-2.5">
            <span className="text-[11px] text-[var(--text-faint)]">我的好友码</span>
            <button
              type="button"
              onClick={() => {
                haptic('light')
                void copyText(profile.id, '好友码')
              }}
              className="tap inline-flex items-center gap-1.5 font-mono text-[12.5px] font-semibold text-[var(--text-strong)]"
            >
              {prettyCode(profile.id)}
              <HugeiconsIcon icon={Copy01Icon} className="size-3.5 text-[var(--text-faint)]" />
            </button>
          </div>
          <GlassButton
            size="lg"
            material="tinted"
            className="w-full bg-[#5b6cff] text-white"
            onClick={() => void submitFriend()}
            disabled={friendCode.length !== 8 || adding}
          >
            添加
          </GlassButton>
        </div>
      </Sheet>
    </div>
  )
}

/* ── 局部组件 ──────────────────────────────────────────────────────────── */

function Mini({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div>
      <p className="text-[9.5px] tracking-[0.1em] text-[var(--text-faint)] uppercase">{label}</p>
      <p className="mt-0.5 text-[12px] font-semibold text-[var(--text-strong)]">
        {value}
        {unit ? <span className="ml-0.5 text-[9px] font-medium text-[var(--text-faint)]">{unit}</span> : null}
      </p>
    </div>
  )
}

function RoomRow({ room, onOpen, onCopy }: { room: Room; onOpen: () => void; onCopy: () => void }) {
  const game = gameById(room.game)
  const timer = useRef<number | null>(null)
  const fired = useRef(false)

  const start = () => {
    fired.current = false
    timer.current = window.setTimeout(() => {
      fired.current = true
      onCopy()
    }, 520)
  }
  const stop = () => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = null
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => {
        if (fired.current) {
          fired.current = false
          return
        }
        onOpen()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen()
      }}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      className="tap flex min-h-[64px] w-full cursor-pointer touch-pan-y items-center gap-3 px-3 py-2.5 text-left"
    >
      <GameTile from={game.from} to={game.to} label={game.short} size={42} />

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13.5px] font-semibold text-[var(--text-strong)]">{room.name}</span>
          {room.locked ? <HugeiconsIcon icon={LockIcon} className="size-3 shrink-0 text-[var(--text-faint)]" /> : null}
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
          <span className="font-mono tracking-[0.08em] text-[var(--text-soft)]">{prettyCode(room.code)}</span>
          <span className="opacity-40">·</span>
          <Avatar initial={initialOf(room.host || '?')} color={room.hostColor} avatar={room.hostAvatar} size="xs" />
          <span className="truncate">{room.host || '未知房主'}</span>
          <span className="opacity-40">·</span>
          <span className={room.mode === 'p2p' ? 'text-emerald-500 dark:text-emerald-400' : undefined}>
            {room.mode === 'p2p' ? '直连' : '中继'}
          </span>
          {room.voice ? (
            <>
              <span className="opacity-40">·</span>
              <span>语音</span>
            </>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="flex items-center gap-1 text-[11px] text-[var(--text-soft)]">
          <HugeiconsIcon icon={UserGroupIcon} className="size-3.5 opacity-60" />
          <span className="font-mono">
            {room.players}
            <span className="text-[var(--text-faint)]">/{room.max}</span>
          </span>
        </span>
        <span className="flex items-center gap-1">
          <PingBars ping={room.ping || 999} />
          <span
            className="font-mono text-[10px]"
            style={{ color: room.ping > 0 ? PING_TONE_COLOR[pingTone(room.ping)] : 'var(--text-faint)' }}
          >
            {room.ping > 0 ? room.ping : '—'}
          </span>
        </span>
      </div>
    </div>
  )
}

function RoomDetail({ room, locked }: { room: Room; locked: boolean }) {
  const game = gameById(room.game)
  return (
    <div className="flex flex-col gap-3 pb-2">
      <div className="flex items-center gap-3">
        <GameTile from={game.from} to={game.to} label={game.short} size={52} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[14px] font-semibold">{game.name}</span>
            <Chip tone={room.mode === 'p2p' ? 'good' : 'quiet'}>{room.mode === 'p2p' ? '直连' : '中继'}</Chip>
          </div>
          <p className="mt-0.5 flex min-w-0 items-center gap-1 truncate text-[11.5px] text-[var(--text-faint)]">
            <Avatar initial={initialOf(room.host || '?')} color={room.hostColor} avatar={room.hostAvatar} size="xs" />
            <span className="truncate">
              房主 {room.host || '未知房主'} · {room.region} · {room.ping > 0 ? `${room.ping} ms` : '延迟未知'}
            </span>
          </p>
        </div>
      </div>

      <div className="rounded-2xl bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] px-3 py-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-[var(--text-faint)]">房间码</span>
          <button
            type="button"
            onClick={() => {
              haptic('success')
              void copyText(prettyCode(room.code), '房间码')
            }}
            className="tap inline-flex items-center gap-1.5 font-mono text-[13px] tracking-[0.16em] text-[var(--text-strong)]"
          >
            {prettyCode(room.code)}
            <HugeiconsIcon icon={Copy01Icon} className="size-3.5 text-[var(--text-faint)]" />
          </button>
        </div>
        <Divider className="my-2" />
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-[var(--text-faint)]">人数</span>
          <span className="font-mono text-[12.5px]">
            {room.players} / {room.max}
          </span>
        </div>
      </div>

      {room.note ? (
        <div className="rounded-2xl border border-[var(--hairline)] px-3 py-2.5">
          <p className="text-[11.5px] leading-relaxed text-[var(--text-soft)]">「{room.note}」</p>
        </div>
      ) : null}

      {room.tags.length > 0 || room.voice ? (
        <div className="flex flex-wrap gap-1.5">
          {room.tags.map((tag) => (
            <Chip key={tag}>{tag}</Chip>
          ))}
          <Chip tone="brand">{room.voice ? '语音已开' : '无语音'}</Chip>
        </div>
      ) : null}

      {locked ? (
        <p className="flex items-start gap-1.5 px-1 text-[11px] leading-relaxed text-[var(--text-faint)]">
          <HugeiconsIcon icon={LockIcon} className="mt-0.5 size-3.5 shrink-0" />
          房主设置了仅好友可加入。现在加入会向房主发送申请，对方同意后就能进入。
        </p>
      ) : null}
    </div>
  )
}

/* ── 扫码 ──────────────────────────────────────────────────────────────── */

/** 条码识别器是浏览器实验特性，类型库没有，按用到的部分声明。 */
interface BarcodeLike {
  rawValue: string
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<BarcodeLike[]>
}
type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike

function createDetector(): BarcodeDetectorLike | null {
  const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
  if (!Ctor) return null
  try {
    return new Ctor({ formats: ['qr_code', 'code_128', 'code_39'] })
  } catch {
    return null
  }
}

/**
 * 真扫码：打开后置相机逐帧识别，认出的文本交给 `normalizeRoom`，
 * 是合法房间码就交给上层加入；面板关闭或组件卸载时停掉相机轨道。
 */
function ScanSheet({ open, onClose, onCode }: { open: boolean; onClose: () => void; onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [status, setStatus] = useState<'starting' | 'scanning' | 'error'>('starting')
  const [error, setError] = useState('')
  const found = useRef(onCode)
  found.current = onCode

  useEffect(() => {
    if (!open) return
    let stream: MediaStream | null = null
    let frame = 0
    let stopped = false

    const stop = () => {
      stopped = true
      window.cancelAnimationFrame(frame)
      stream?.getTracks().forEach((track) => track.stop())
      stream = null
      if (video.current) video.current.srcObject = null
    }

    const run = async () => {
      const detector = createDetector()
      if (!detector || !navigator.mediaDevices?.getUserMedia) {
        setStatus('error')
        setError('当前浏览器不支持扫码')
        return
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (stopped) {
          stream.getTracks().forEach((track) => track.stop())
          stream = null
          return
        }
        const element = video.current
        if (!element) return
        element.srcObject = stream
        await element.play()
        if (stopped) return
        setStatus('scanning')

        const tick = async () => {
          if (stopped) return
          try {
            const codes = await detector.detect(element)
            for (const item of codes) {
              const code = normalizeRoom(item.rawValue)
              if (code) {
                stop()
                found.current(code)
                return
              }
            }
          } catch {
            /* 这一帧没认出来：接着看下一帧。 */
          }
          if (!stopped) frame = window.requestAnimationFrame(() => void tick())
        }
        void tick()
      } catch (cause) {
        if (stopped) return
        setStatus('error')
        setError(cause instanceof Error ? cause.message : '无法打开相机')
      }
    }

    setStatus('starting')
    setError('')
    void run()
    return stop
  }, [open])

  return (
    <Sheet open={open} onClose={onClose} title="扫码加入" description="对准好友的房间码，二维码或条码都可以">
      <div className="flex flex-col gap-3 pb-1">
        <div className="relative aspect-[4/3] overflow-hidden rounded-[22px] border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_8%,transparent)]">
          <video ref={video} playsInline muted className="absolute inset-0 h-full w-full object-cover" />
          {['left-4 top-4 border-l-2 border-t-2', 'right-4 top-4 border-r-2 border-t-2', 'left-4 bottom-4 border-l-2 border-b-2', 'right-4 bottom-4 border-r-2 border-b-2'].map(
            (corner) => (
              <span key={corner} className={cn('absolute size-7 rounded-[6px] border-[var(--brand)]', corner)} />
            ),
          )}
          {status === 'scanning' ? (
            <span className="absolute inset-x-6 top-1/2 h-0.5 animate-pulse rounded-full bg-[var(--brand)]" />
          ) : (
            <div className="absolute inset-0 grid place-items-center px-6 text-center">
              <div className="flex flex-col items-center gap-1.5 text-[var(--text-faint)]">
                <HugeiconsIcon icon={Camera01Icon} className="size-8" />
                <p className="text-[11.5px]">{status === 'starting' ? '正在打开相机…' : error}</p>
              </div>
            </div>
          )}
        </div>

        <p className="px-1 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
          首次使用会请求相机权限。画面只在本机识别，识别到房间码后自动加入。
        </p>
      </div>
    </Sheet>
  )
}
