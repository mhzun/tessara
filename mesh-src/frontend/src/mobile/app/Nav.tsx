import {
  GameController01Icon,
  Home01Icon,
  Mic01Icon,
  Route01Icon,
  Settings01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import type { ReactNode } from 'react'

import type { Route } from '@/app/router'
import { initialOf } from '@/core/profile'
import { app } from '@/core/state'
import { useStore } from '@/core/store'
import { cn } from '@/lib/utils'
import { haptic } from '@/lib/device'

import { Logo } from './Logo'
import { Avatar } from './ui'

type Item = { value: Route; label: string; icon: ReactNode }

const ITEMS: Item[] = [
  { value: 'lobby', label: '大厅', icon: <HugeiconsIcon icon={Home01Icon} /> },
  { value: 'room', label: '房间', icon: <HugeiconsIcon icon={GameController01Icon} /> },
  { value: 'tunnel', label: '隧道', icon: <HugeiconsIcon icon={Route01Icon} /> },
  { value: 'voice', label: '语音', icon: <HugeiconsIcon icon={Mic01Icon} /> },
  { value: 'settings', label: '设置', icon: <HugeiconsIcon icon={Settings01Icon} /> },
]

/**
 * 导航的两种形态。
 *
 * 手机是贴在底边安全区里的导航栏，拇指本来就在那儿。平板是左侧的竖栏：11 英寸屏幕上底栏
 * 会压在手掌下面，还白白让页面矮 120 像素。同一组入口、同一个顺序、同一个组件，只在 `md`
 * 换轴向。
 */
export function Nav({
  route,
  onNavigate,
  inRoom,
  hidden,
}: {
  route: Route
  onNavigate: (route: Route) => void
  inRoom: boolean
  /** 房间页会在底栏的位置钉自己的通话条。 */
  hidden?: boolean
}) {
  const profile = useStore(app, (state) => state.profile)

  return (
    <nav
      aria-label="主导航"
      className={cn(
        'fixed inset-x-0 bottom-0 z-40 flex border-t border-[var(--hairline)]',
        'bg-[color-mix(in_srgb,var(--background)_78%,transparent)] backdrop-blur-2xl backdrop-saturate-150',
        'md:inset-y-0 md:right-auto md:w-[76px] md:flex-col md:justify-start md:gap-1 md:border-t-0 md:border-r md:pt-[calc(var(--safe-top)+22px)] md:pb-6',
        /* 房间页在底栏位置钉了通话条；竖栏不碍事，继续留着。 */
        hidden && 'hidden md:flex',
      )}
      style={{ paddingBottom: 'var(--safe-bottom)' }}
    >
      {/* 竖栏顶部放标志、底部放账号；底栏没有这两样。 */}
      <div className="hidden md:mb-7 md:flex md:justify-center">
        <Logo size={30} />
      </div>

      {ITEMS.map((item) => {
        const active = route === item.value
        const badge = item.value === 'room' && inRoom
        return (
          <button
            key={item.value}
            type="button"
            aria-current={active ? 'page' : undefined}
            onClick={() => {
              if (active) return
              haptic('light')
              onNavigate(item.value)
            }}
            className={cn(
              'relative flex flex-1 flex-col items-center justify-center gap-0.5 transition-colors duration-150',
              'h-[var(--dock)] [&_svg]:size-[22px]',
              active ? 'text-[var(--brand)]' : 'text-[var(--text-soft)]',
              'md:h-auto md:w-[60px] md:flex-none md:gap-1 md:rounded-2xl md:py-2.5',
              'md:mx-auto md:[&_svg]:size-[21px]',
              !active && 'md:hover:text-[var(--text-soft)]',
              active && 'md:bg-[color-mix(in_srgb,var(--brand)_14%,transparent)]',
            )}
          >
            <span className="relative">
              {item.icon}
              {badge ? (
                <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-emerald-400 ring-2 ring-[var(--background)]" />
              ) : null}
            </span>
            <span className={cn('text-[10px] leading-none font-medium', active ? 'opacity-100' : 'opacity-80')}>
              {item.label}
            </span>
            {active ? (
              <span className="absolute top-0 h-[2.5px] w-6 rounded-full bg-[var(--brand)] md:hidden" />
            ) : null}
          </button>
        )
      })}

      <div className="hidden md:mt-auto md:flex md:flex-col md:items-center md:gap-2">
        <span className="h-px w-6 bg-[var(--hairline)]" />
        <Avatar initial={initialOf(profile.name)} color={profile.color} avatar={profile.avatar} size="sm" ring />
      </div>
    </nav>
  )
}
