import { BellIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'

import type { Route } from '@/app/router'
import { initialOf } from '@/core/profile'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { haptic } from '@/lib/device'

import { Logo } from './Logo'
import { Avatar, StatusDot } from './ui'

const TITLES: Record<Route, string> = {
  lobby: '大厅',
  room: '房间',
  tunnel: '隧道',
  voice: '语音',
  settings: '设置',
}

/**
 * 顶栏：品牌、当前所在页，以及不离开页面就能伸手够到的两样东西——链路状态与通知。
 *
 * 它是外壳这一列里的普通一项，不是盖在页面上的，所以不需要模糊、不会滑到状态栏下面，
 * 下面的页面自己拥有这一屏唯一的滚动。
 */
export function TopBar({
  route,
  latency,
  link,
  unread,
  onOpenNotifications,
  onOpenSearch,
  onOpenProfile,
}: {
  route: Route
  /** 链路 RTT（毫秒），0 表示还没有测到。 */
  latency: number
  link: 'direct' | 'relay' | 'connecting' | 'off'
  unread: number
  onOpenNotifications: () => void
  onOpenSearch: () => void
  onOpenProfile: () => void
}) {
  const profile = useStore(app, (state) => state.profile)
  const tone = link === 'off' ? 'idle' : link === 'direct' ? 'good' : 'warn'
  const label = link === 'off' ? '未连接' : link === 'connecting' ? '连接中' : latency > 0 ? `${latency}ms` : '已连接'

  return (
    <header
      className="relative z-20 flex shrink-0 items-end gap-2.5 px-4 pb-2.5"
      style={{ paddingTop: 'calc(var(--safe-top) + 10px)' }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Logo size={24} />
        <span className="text-[15px] leading-none font-semibold tracking-[-0.02em] text-[var(--text-strong)]">Tessara</span>
        <span className="text-[12px] leading-none text-[var(--text-faint)]">·</span>
        <span className="truncate text-[12.5px] leading-none text-[var(--text-soft)]">{TITLES[route]}</span>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            haptic('light')
            onOpenNotifications()
          }}
          aria-label={`通知${unread ? `，${unread} 条未读` : ''}`}
          className="tap relative grid size-10 place-items-center rounded-full border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] text-[var(--text-soft)]"
        >
          <HugeiconsIcon icon={BellIcon} className="size-[19px]" />
          {unread ? (
            <span className="absolute top-1.5 right-1.5 grid min-w-[15px] place-items-center rounded-full bg-rose-500 px-1 text-[9px] leading-[15px] font-semibold text-white">
              {unread}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="搜索"
          className="tap hidden size-10 place-items-center rounded-full border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] text-[var(--text-soft)] sm:grid"
        >
          <HugeiconsIcon icon={Search01Icon} className="size-[19px]" />
        </button>

        <button
          type="button"
          onClick={onOpenProfile}
          aria-label="个人资料"
          className="tap flex h-10 items-center gap-2 rounded-full pr-1 pl-1"
        >
          <Avatar initial={initialOf(profile.name)} color={profile.color} avatar={profile.avatar} size="sm" ring />
          <span className="hidden items-center gap-1.5 pr-1.5 lg:flex">
            <StatusDot tone={tone} pulse={link !== 'off'} />
            <span className="font-mono text-[11px] text-[var(--text-faint)]">{label}</span>
          </span>
        </button>
      </div>
    </header>
  )
}
