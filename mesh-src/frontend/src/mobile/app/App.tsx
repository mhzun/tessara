import { ArrowRight01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useMemo, useState } from 'react'

import { refreshGlassSoon } from '@/app/glass'
import type { Route } from '@/app/router'
import { GlassButton } from '@/components/liquid-glass'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { GlassToaster } from '@/components/liquid-glass/glass-toast'
import { inviteFriend, joinRoom, markAllNoticesRead, navigate, runNoticeAction } from '@/core/actions'
import { initialOf } from '@/core/profile'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { GAMES, gameById, prettyCode } from '@/data/catalog'
import { haptic } from '@/lib/device'

import { Lobby } from '../screens/Lobby'
import { Room } from '../screens/Room'
import { Settings } from '../screens/Settings'
import { Tunnel } from '../screens/Tunnel'
import { Voice } from '../screens/Voice'
import { Backdrop } from './Backdrop'
import { Nav } from './Nav'
import { ServerSheet } from './ServerSetup'
import { Sheet } from './Sheet'
import { TopBar } from './TopBar'
import { Avatar, Card, Chip, Divider, GameTile, ListRow, Section, StatusDot } from './ui'

/**
 * 手机端外壳：顶栏、导航、页面、通知与搜索两个面板。
 *
 * 状态与动作全部来自 `@/core/state` 与 `@/core/actions`，和桌面端共用同一份——外壳只负责
 * 把它们摆成手机的样子。路由也是共用的（`route` + `navigate`）。
 */
export default function App() {
  const route = useStore(app, (state) => state.route)
  const ready = useStore(app, (state) => state.ready)
  const inRoom = useStore(app, (state) => state.session !== null)
  const link = useStore(app, (state) => {
    const session = state.session
    if (!session || session.disconnected) return { state: 'off' as const, rtt: 0 }
    if (session.link.phase !== 'ready') return { state: 'connecting' as const, rtt: 0 }
    return { state: session.link.path === 'P2P' ? ('direct' as const) : ('relay' as const), rtt: session.rtt }
  })
  const notices = useStore(app, (state) => state.notices)
  const rooms = useStore(app, (state) => state.rooms)
  const friends = useStore(app, (state) => state.friends)
  /** 壳里没有「同源」：首次启动还没有服务器地址，别的页面都用不了。 */
  const needsServer = useStore(app, (state) => state.desktop.platform !== 'browser' && !state.server)
  const unread = useMemo(() => notices.filter((notice) => !notice.read).length, [notices])

  const [noticesOpen, setNoticesOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')

  // 页面整体换掉而玻璃宿主位置不变时，引擎会继续用旧画面，所以切页后主动通知它重拍。
  useEffect(() => {
    refreshGlassSoon()
  }, [route])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) {
      return {
        rooms: rooms.slice(0, 3),
        games: GAMES.slice(0, 3),
        friends: friends.filter((friend) => friend.status !== 'offline').slice(0, 3),
      }
    }
    return {
      rooms: rooms.filter((room) => `${room.name}${room.code}${room.host}`.toLowerCase().includes(q)).slice(0, 5),
      games: GAMES.filter((game) => `${game.name}${game.short}`.toLowerCase().includes(q)).slice(0, 4),
      friends: friends.filter((friend) => friend.name.toLowerCase().includes(q)).slice(0, 4),
    }
  }, [query, rooms, friends])

  const render = (target: Route) => {
    switch (target) {
      case 'lobby':
        return <Lobby />
      case 'room':
        return <Room />
      case 'tunnel':
        return <Tunnel />
      case 'voice':
        return <Voice />
      case 'settings':
        return <Settings />
    }
  }

  return (
    <div className="relative flex h-[100dvh] flex-col overflow-hidden">
      <Backdrop />

      <div className="relative z-10 flex min-h-0 flex-1 flex-col md:pl-[76px]">
        <TopBar
          route={route}
          latency={link.rtt}
          link={link.state}
          unread={unread}
          onOpenNotifications={() => setNoticesOpen(true)}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenProfile={() => navigate('settings')}
        />

        <main className="relative flex min-h-0 flex-1 flex-col">
          {ready ? (
            <div key={route} className="flex min-h-0 flex-1 flex-col">
              {render(route)}
            </div>
          ) : null}
        </main>
      </div>

      <Nav route={route} onNavigate={navigate} inRoom={inRoom} hidden={route === 'room' && inRoom} />

      {/* 提示从导航栏上方升起：是底部的小纸条，不是盖住顶栏的横幅。 */}
      <GlassToaster side="bottom" align="center" offset={92} gather={false} title="通知" labels={{ less: '收起', clear: '全部清除' }} />

      {/* 壳里首次启动：先填服务器地址，连上之后才进主界面。 */}
      <ServerSheet open={needsServer} onClose={() => {}} dismissible={false} />

      {/* ── 通知 ──────────────────────────────────────────────────────── */}
      <Sheet
        open={noticesOpen}
        onClose={() => setNoticesOpen(false)}
        title="通知"
        description="邀请、申请与链路提醒"
        size="tall"
        footer={
          <div className="flex gap-2">
            <GlassButton size="lg" className="flex-1" onClick={() => setNoticesOpen(false)}>
              关闭
            </GlassButton>
            <GlassButton
              size="lg"
              material="tinted"
              className="flex-1 bg-[#5b6cff] text-white"
              onClick={() => {
                markAllNoticesRead()
                setNoticesOpen(false)
              }}
            >
              全部已读
            </GlassButton>
          </div>
        }
      >
        <div className="flex flex-col gap-1 pb-1">
          {notices.length ? (
            notices.map((notice, index) => (
              <div key={notice.id}>
                {index > 0 ? <Divider className="ml-6" /> : null}
                <button
                  type="button"
                  onClick={() => {
                    haptic('light')
                    setNoticesOpen(false)
                    void runNoticeAction(notice)
                  }}
                  className="tap flex w-full items-start gap-2.5 rounded-2xl px-2 py-3 text-left"
                >
                  <span className="mt-1.5">
                    <StatusDot tone={notice.tone} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] leading-snug font-medium">{notice.title}</span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-faint)]">{notice.detail}</span>
                    <span className="mt-1 block font-mono text-[10px] text-[var(--text-faint)] opacity-70">{notice.time}</span>
                  </span>
                  {notice.action ? <HugeiconsIcon icon={ArrowRight01Icon} className="mt-1 size-3.5 shrink-0 text-[var(--text-faint)]" /> : null}
                </button>
              </div>
            ))
          ) : (
            <p className="py-10 text-center text-[12px] text-[var(--text-faint)]">还没有通知</p>
          )}
        </div>
      </Sheet>

      {/* ── 搜索 ──────────────────────────────────────────────────────── */}
      <Sheet open={searchOpen} onClose={() => setSearchOpen(false)} title="搜索" description="房间、游戏或好友" size="tall">
        <div className="flex flex-col gap-4 pb-2">
          <GlassInput
            size="lg"
            className="w-full"
            autoFocus
            aria-label="搜索"
            placeholder="房间码、游戏名、好友…"
            value={query}
            onValueChange={setQuery}
            start={<HugeiconsIcon icon={Search01Icon} />}
            clearLabel="清空搜索"
          />

          {results.rooms.length ? (
            <Section title="房间">
              <Card className="overflow-hidden">
                {results.rooms.map((item, index) => {
                  const game = gameById(item.game)
                  return (
                    <div key={item.id}>
                      {index > 0 ? <Divider className="ml-[58px]" /> : null}
                      <ListRow
                        leading={<GameTile from={game.from} to={game.to} label={game.short} size={38} />}
                        title={item.name}
                        detail={`${prettyCode(item.code)} · ${game.name} · ${item.players}/${item.max}`}
                        onClick={() => {
                          setSearchOpen(false)
                          void joinRoom(item.code)
                        }}
                      />
                    </div>
                  )
                })}
              </Card>
            </Section>
          ) : null}

          {results.games.length ? (
            <Section title="游戏">
              <Card className="overflow-hidden">
                {results.games.map((game, index) => (
                  <div key={game.id}>
                    {index > 0 ? <Divider className="ml-[58px]" /> : null}
                    <ListRow
                      leading={<GameTile from={game.from} to={game.to} label={game.short} size={38} />}
                      title={game.name}
                      detail={game.transport === 'lan' ? '虚拟局域网联机' : game.transport === 'p2p' ? 'P2P 直连' : '专用服务器'}
                      trailing={<Chip>{game.transport === 'lan' ? 'LAN' : game.transport === 'p2p' ? 'P2P' : 'DED'}</Chip>}
                      onClick={() => {
                        setSearchOpen(false)
                        app.set({ lobbyGame: game.id })
                        navigate('lobby')
                      }}
                    />
                  </div>
                ))}
              </Card>
            </Section>
          ) : null}

          {results.friends.length ? (
            <Section title="好友">
              <Card className="overflow-hidden">
                {results.friends.map((friend, index) => (
                  <div key={friend.id}>
                    {index > 0 ? <Divider className="ml-[58px]" /> : null}
                    <ListRow
                      leading={<Avatar initial={friend.initial || initialOf(friend.name)} color={friend.color} avatar={friend.avatar} size="md" />}
                      title={friend.name}
                      detail={friend.detail}
                      onClick={() => {
                        setSearchOpen(false)
                        void inviteFriend(friend.id, friend.name)
                      }}
                    />
                  </div>
                ))}
              </Card>
            </Section>
          ) : null}

          {!results.rooms.length && !results.games.length && !results.friends.length ? (
            <p className="py-10 text-center text-[12px] text-[var(--text-faint)]">没有找到「{query}」</p>
          ) : null}
        </div>
      </Sheet>
    </div>
  )
}
