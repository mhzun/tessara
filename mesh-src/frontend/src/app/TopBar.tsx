import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  GameController01Icon,
  Home01Icon,
  Mic01Icon,
  Notification01Icon,
  Radar01Icon,
  Route01Icon,
  Settings01Icon,
  UserGroupIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useId } from 'react'

import { GlassButtonGroup, GlassButtonGroupItem, GlassTabs } from '@/components/liquid-glass'
import {
  GlassPopover,
  GlassPopoverClose,
  GlassPopoverContent,
  GlassPopoverTitle,
  GlassPopoverTrigger,
} from '@/components/liquid-glass/glass-popover'
import { GlassSearch } from '@/components/liquid-glass/glass-search'
import { toast } from '@/components/liquid-glass/glass-toast'

import { inviteFriend, joinRoom, markAllNoticesRead, navigate, runNoticeAction } from '@/core/actions'
import { initialOf } from '@/core/profile'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { GAMES, gameById } from '@/data/catalog'
import type { Notice } from '@/data/types'
import { linkLabel, rttTone } from './labels'
import type { Route } from './router'
import { Avatar, Chip, StatusDot } from './ui'
import { WindowControls } from './WindowControls'

export function Logo({ size = 30 }: { size?: number }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <linearGradient id={`lg-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a78bfa" />
          <stop offset="0.55" stopColor="#4cc9f0" />
          <stop offset="1" stopColor="#f472b6" />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r="19" fill="none" stroke={`url(#lg-${id})`} strokeWidth="4" strokeLinecap="round" strokeDasharray="86 34" transform="rotate(-32 32 32)" />
      <circle cx="32" cy="32" r="6.5" fill={`url(#lg-${id})`} />
      <circle cx="49" cy="16" r="3.2" fill={`url(#lg-${id})`} />
    </svg>
  )
}

const NAV: { value: Route; label: string; icon: React.ReactNode }[] = [
  { value: 'lobby', label: '大厅', icon: <HugeiconsIcon icon={Home01Icon} /> },
  { value: 'room', label: '房间', icon: <HugeiconsIcon icon={GameController01Icon} /> },
  { value: 'tunnel', label: '隧道', icon: <HugeiconsIcon icon={Route01Icon} /> },
  { value: 'voice', label: '语音', icon: <HugeiconsIcon icon={Mic01Icon} /> },
  { value: 'settings', label: '设置', icon: <HugeiconsIcon icon={Settings01Icon} /> },
]

const ACTION_LABEL: Record<string, string> = { join: '加入', accept: '同意', route: '查看' }

export function TopBar() {
  const route = useStore(app, (state) => state.route)
  const profile = useStore(app, (state) => state.profile)
  const friends = useStore(app, (state) => state.friends)
  const rooms = useStore(app, (state) => state.rooms)
  const notices = useStore(app, (state) => state.notices)
  const desktopAvailable = useStore(app, (state) => state.desktop.available)
  const net = useStore(app, (state) => {
    const session = state.session
    const connected = session?.link.phase === 'ready'
    const tone: 'good' | 'ok' | 'bad' | 'warn' | 'idle' = connected
      ? rttTone(session.rtt)
      : session
        ? 'warn'
        : state.backend.reachable
          ? 'good'
          : 'bad'
    return {
      connected,
      label: connected ? linkLabel(session.link) : session?.joining ? '连接中' : session?.disconnected ? '已断开' : state.backend.reachable ? '后端' : '后端不可达',
      rtt: connected && session.rtt > 0 ? session.rtt : state.backend.reachable ? state.backend.latency : 0,
      tone,
    }
  })

  const onlineFriends = friends.filter((friend) => friend.status !== 'offline').length
  const unread = notices.filter((notice) => !notice.read).length

  const layers = [
    {
      value: 'rooms',
      label: '房间',
      icon: <HugeiconsIcon icon={Home01Icon} />,
      items: rooms.map((room) => ({
        value: room.code,
        label: room.name,
        description: `${room.code} · ${gameById(room.game).name} · ${room.host}`,
        keywords: [room.host, room.code, gameById(room.game).name, room.note ?? ''],
      })),
    },
    {
      value: 'games',
      label: '游戏',
      icon: <HugeiconsIcon icon={GameController01Icon} />,
      items: GAMES.map((game) => ({
        value: game.id,
        label: game.name,
        description: `${rooms.filter((room) => room.game === game.id).length} 个房间在玩`,
        keywords: [game.short],
      })),
    },
    {
      value: 'friends',
      label: '好友',
      icon: <HugeiconsIcon icon={UserGroupIcon} />,
      items: friends.map((friend) => ({
        value: friend.id,
        label: friend.name,
        description: friend.detail,
        keywords: [friend.detail],
      })),
    },
  ]

  return (
    <header
      // deep：整条标题栏都能拖（Tauri 的裸属性只认元素自身，子元素铺满时就拖不动了）；
      // 按钮、输入框、tab 这些可点元素会自动挡住拖拽，搜索框整块显式关掉。
      data-tauri-drag-region="deep"
      className="relative z-20 flex h-[68px] shrink-0 items-center gap-4 border-b border-[var(--hairline)] px-5"
    >
      <div className="flex shrink-0 items-center gap-2.5">
        <Logo />
        <span className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-strong)]">Tessara</span>
        <Chip tone="brand">BETA</Chip>
      </div>

      <div className="hidden shrink-0 lg:block">
        <GlassTabs
          aria-label="主导航"
          size="md"
          value={route}
          onValueChange={(next) => navigate(next as Route)}
          options={NAV.map((item) => ({ value: item.value, label: item.label, icon: item.icon }))}
        />
      </div>

      <div data-tauri-drag-region="false" className="hidden min-w-0 flex-1 justify-center xl:flex">
        <GlassSearch
          label="搜索房间、游戏或好友"
          placeholder="搜索房间、游戏或好友…"
          className="w-full max-w-[380px]"
          layers={layers}
          onAction={(item, layer) => {
            if (layer.value === 'rooms') {
              void joinRoom(item.value)
              return
            }
            if (layer.value === 'games') {
              app.set({ lobbyGame: item.value })
              navigate('lobby')
              toast('已按游戏筛选', { description: item.label })
              return
            }
            void inviteFriend(item.value, item.label)
          }}
        />
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-3">
        <div
          className="hidden h-8 items-center gap-2 rounded-full border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] pr-3 pl-2.5 md:flex"
          title={net.connected ? '端到端加密链路' : '尚未进入房间'}
        >
          <StatusDot tone={net.tone} pulse={net.connected} />
          <span className="text-[11px] font-medium text-[var(--text-soft)]">{net.label}</span>
          {net.rtt > 0 ? <span className="font-mono text-[11px] text-[var(--text-faint)]">{net.rtt}ms</span> : null}
        </div>

        <GlassPopover>
          <GlassPopoverTrigger className="relative !h-10 w-10 !px-0" aria-label={unread > 0 ? `通知（${unread} 条未读）` : '通知'}>
            <HugeiconsIcon icon={Notification01Icon} />
            {unread > 0 ? <span className="absolute top-2 right-2.5 size-1.5 rounded-full bg-rose-400" /> : null}
          </GlassPopoverTrigger>
          <GlassPopoverContent over="edge" side="bottom" align="end" className="w-[344px]">
            <div className="flex items-center gap-2">
              <GlassPopoverTitle>通知</GlassPopoverTitle>
              <Chip tone={unread > 0 ? 'brand' : 'quiet'}>{unread > 0 ? `${unread} 条未读` : '全部已读'}</Chip>
            </div>
            {notices.length === 0 ? (
              <p className="px-1 py-6 text-center text-[11.5px] opacity-60">还没有通知。邀请、网络波动与对端进出都会出现在这里。</p>
            ) : (
              <ul className="flex max-h-[320px] flex-col overflow-y-auto">
                {notices.slice(0, 12).map((notice) => (
                  <li key={notice.id} className="flex gap-3 rounded-2xl px-1 py-2.5">
                    <span className="mt-1.5">
                      <StatusDot tone={notice.tone} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] leading-snug font-medium">{notice.title}</span>
                      <span className="mt-0.5 block text-[11px] leading-snug opacity-60">{notice.detail}</span>
                      <span className="mt-1 block font-mono text-[10px] opacity-40">{notice.time}</span>
                    </span>
                    {notice.action ? (
                      <button
                        type="button"
                        className="press shrink-0 self-center rounded-full border border-current/20 px-2.5 py-1 text-[11px] font-medium hover:bg-black/5"
                        onClick={() => void runNoticeAction(notice as Notice)}
                      >
                        {ACTION_LABEL[notice.action.kind]}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                className="press inline-flex h-9 items-center gap-1 rounded-full px-3 text-[12px] font-medium opacity-70 hover:opacity-100"
                onClick={() => navigate('settings')}
              >
                通知设置
                <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
              </button>
              <GlassPopoverClose variant="solid" onClick={() => markAllNoticesRead()}>
                全部已读
              </GlassPopoverClose>
            </div>
          </GlassPopoverContent>
        </GlassPopover>

        <GlassButtonGroup aria-label="快捷操作" size="md">
          <GlassButtonGroupItem aria-label="网络诊断" reveal="诊断" onClick={() => navigate('tunnel')}>
            <HugeiconsIcon icon={Radar01Icon} />
          </GlassButtonGroupItem>
          <GlassButtonGroupItem aria-label="设置" reveal="设置" onClick={() => navigate('settings')}>
            <HugeiconsIcon icon={Settings01Icon} />
          </GlassButtonGroupItem>
        </GlassButtonGroup>

        <button
          type="button"
          onClick={() => navigate('settings')}
          className="press flex items-center gap-2 rounded-full py-1 pr-2 pl-1 hover:bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)]"
          aria-label="个人资料"
        >
          <Avatar initial={initialOf(profile.name)} color={profile.color} avatar={profile.avatar} size="md" ring />
          <span className="hidden text-left leading-tight xl:block">
            <span className="block text-[12px] font-semibold">{profile.name}</span>
            <span className="block text-[10px] text-[var(--text-faint)]">{onlineFriends} 位好友在线</span>
          </span>
          <HugeiconsIcon icon={ArrowDown01Icon} className="hidden size-3.5 text-[var(--text-faint)] xl:block" />
        </button>

        {desktopAvailable ? <WindowControls /> : null}
      </div>
    </header>
  )
}
