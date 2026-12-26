import { Component, useEffect, useState, type ReactNode } from 'react'

import { GlassButton } from '@/components/liquid-glass'
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast'

import { initApp, navigate } from '@/core/actions'
import { APP_VERSION } from '@/core/config'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { useMediaQuery } from '@/lib/device'
import MobileApp from '@/mobile/app/App'
import { Lobby } from '@/screens/Lobby'
import { Room } from '@/screens/Room'
import { Settings } from '@/screens/Settings'
import { Tunnel } from '@/screens/Tunnel'
import { Voice } from '@/screens/Voice'
import { Backdrop } from './Backdrop'
import { refreshGlassSoon } from './glass'
import { linkLabel, signalingLabel } from './labels'
import type { Route } from './router'
import { TopBar } from './TopBar'
import { Panel, StatusDot } from './ui'

/**
 * 根组件：视口比 `lg` 窄（手机、平板竖屏）或者主要输入是触屏（手机浏览器开了「电脑版」，
 * 视口被放大到 980 像素）时用手机端外壳，否则用桌面端外壳。
 * 两套外壳共用同一份状态与动作（`@/core/state`、`@/core/actions`），所以窗口尺寸跨过断点
 * 时只是换一套界面，房间、链路与设置都不会丢。
 */
export default function App() {
  const mobile = useMediaQuery('(max-width: 1023.98px), (pointer: coarse)')

  useEffect(() => {
    void initApp()
  }, [])

  useEffect(() => {
    const root = document.documentElement
    if (mobile) root.dataset.ui = 'mobile'
    else delete root.dataset.ui
  }, [mobile])

  return mobile ? <MobileApp /> : <DesktopApp />
}

function DesktopApp() {
  const route = useStore(app, (state) => state.route)
  const inRoom = useStore(app, (state) => state.session !== null)
  const ready = useStore(app, (state) => state.ready)

  const render = (target: Route) => {
    switch (target) {
      case 'lobby':
        return <Lobby />
      case 'room':
        return inRoom ? <Room /> : <NoRoom />
      case 'tunnel':
        return <Tunnel />
      case 'voice':
        return <Voice />
      case 'settings':
        return <Settings />
    }
  }

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden">
      <Backdrop />

      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
        <TopBar />

        <main className="relative flex min-h-0 flex-1 flex-col overflow-x-auto">
          {ready ? (
            <PageBoundary>
              <PageTransition route={route} render={render} />
            </PageBoundary>
          ) : null}
        </main>

        <Footer />
      </div>

      <GlassToaster side="bottom" align="end" gather={false} title="通知" labels={{ less: '收起', clear: '全部清除' }} />
    </div>
  )
}

/**
 * 页面切换：旧页面淡出、新页面淡入并略微上浮，两者短暂重叠。
 * 动画结束后主动通知玻璃引擎重拍（宿主没动，引擎不会自己重拍）。
 */
function PageTransition({ route, render }: { route: Route; render: (route: Route) => ReactNode }) {
  const [shown, setShown] = useState<Route>(route)
  const [leaving, setLeaving] = useState<Route | null>(null)

  useEffect(() => {
    if (route === shown) return
    setLeaving(shown)
    setShown(route)
  }, [route, shown])

  // 退场计时单独挂在 leaving 上：否则路由追上 shown 时会把刚排的计时清掉，旧页面永远留在 DOM 里。
  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(() => {
      setLeaving(null)
      refreshGlassSoon()
    }, 180)
    return () => window.clearTimeout(timer)
  }, [leaving])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {leaving ? (
        <div key={`out-${leaving}`} className="page-leave pointer-events-none absolute inset-0 flex min-h-0 flex-col">
          {render(leaving)}
        </div>
      ) : null}
      <div key={`in-${shown}`} className="page-enter flex min-h-0 flex-1 flex-col">
        {render(shown)}
      </div>
    </div>
  )
}

/** 某个页面抛错时只换掉这一页，不让整个应用白屏。 */
class PageBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Panel className="w-[min(520px,100%)] items-center px-8 py-10 text-center">
          <h2 className="text-[17px] font-semibold tracking-tight">这个页面出错了</h2>
          <p className="mt-2 max-w-[380px] font-mono text-[11px] leading-relaxed text-[var(--text-soft)]">{this.state.error.message}</p>
          <div className="mt-5 flex items-center gap-2">
            <GlassButton
              size="lg"
              material="tinted"
              className="bg-[#5b6cff] text-white"
              onClick={() => {
                this.setState({ error: null })
                navigate('lobby')
              }}
            >
              回到大厅
            </GlassButton>
            <GlassButton size="lg" onClick={() => window.location.reload()}>
              重新加载
            </GlassButton>
          </div>
        </Panel>
      </div>
    )
  }
}

function Footer() {
  const status = useStore(app, (state) => {
    const session = state.session
    const connected = session?.link.phase === 'ready'
    const tone: 'good' | 'warn' | 'idle' = connected ? 'good' : session ? 'warn' : 'idle'
    return {
      connected,
      tone,
      link: connected ? `${linkLabel(session.link)} · 端到端加密` : session?.joining ? '正在建立链路' : session?.disconnected ? '链路已断开' : '未加入房间',
      room: session ? `${session.code} · ${session.room.name}` : '',
      signaling: session && !session.disconnected ? signalingLabel(session.link.signaling) : '',
    }
  })

  return (
    <footer className="relative z-10 hidden h-7 shrink-0 items-center gap-4 border-t border-[var(--hairline)] px-5 text-[10px] text-[var(--text-faint)] lg:flex">
      <span className="flex items-center gap-1.5">
        <StatusDot tone={status.tone} pulse={status.connected} />
        {status.link}
      </span>
      {status.room ? (
        <>
          <span className="opacity-40">|</span>
          <span className="font-mono">{status.room}</span>
        </>
      ) : null}
      <span className="ml-auto flex items-center gap-3">
        {status.signaling ? (
          <>
            <span>信令 {status.signaling}</span>
            <span className="opacity-40">|</span>
          </>
        ) : null}
        <span className="font-mono">v{APP_VERSION}</span>
      </span>
    </footer>
  )
}

function NoRoom() {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <Panel className="w-[min(460px,100%)] items-center px-8 py-10 text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-full border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)]">
          <span className="font-mono text-[13px] text-[var(--text-faint)]">···</span>
        </div>
        <h2 className="mt-4 text-[17px] font-semibold tracking-tight">还没有加入房间</h2>
        <p className="mt-2 max-w-[300px] text-[11.5px] leading-relaxed text-[var(--text-soft)]">
          在大厅输入房间码，或者自己创建一个。加入后会自动建立端到端加密的链路，语音与端口转发随后可用。
        </p>
        <div className="mt-5 flex items-center gap-2">
          <GlassButton size="lg" material="tinted" className="bg-[#5b6cff] text-white" onClick={() => navigate('lobby')}>
            去大厅加入房间
          </GlassButton>
          <GlassButton size="lg" onClick={() => toast('房间码格式', { description: '4 段 × 4 位字符，例如 ABCD-EFGH-IJKL-MNOP；由房主创建后发给你' })}>
            怎么拿到房间码
          </GlassButton>
        </div>
      </Panel>
    </div>
  )
}
