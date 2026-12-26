import { useId, type CSSProperties, type ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { PING_TONE_COLOR, pingTone } from '@/data/catalog'

/* ── Surfaces ────────────────────────────────────────────────────────────────
   Mobile geometry: 22 px corners, 16 px page gutter, a hairline and a 3.5%
   wash. A card is a plain element — the glass belongs to the controls, and on
   a phone there are far fewer of those than on the desktop shell. */

export function Card({
  children,
  className,
  as: Tag = 'section',
  onClick,
}: {
  children: ReactNode
  className?: string
  as?: 'section' | 'div' | 'aside'
  onClick?: () => void
}) {
  return (
    <Tag
      onClick={onClick}
      className={cn(
        'rounded-[22px] border border-[var(--panel-border)] bg-[var(--panel)]',
        onClick && 'tap',
        className,
      )}
    >
      {children}
    </Tag>
  )
}

export function CardHead({
  title,
  meta,
  actions,
  className,
}: {
  title: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex items-center gap-2 px-4 pt-3.5 pb-2.5', className)}>
      <h2 className="text-[15px] font-semibold tracking-tight text-[var(--text-strong)]">{title}</h2>
      {meta ? <span className="text-[11.5px] font-medium text-[var(--text-faint)]">{meta}</span> : null}
      <div className="ml-auto flex items-center gap-1.5">{actions}</div>
    </div>
  )
}

/**
 * A quiet glass body for buttons that should not shout.
 *
 * Tinted glass takes its colour from the element's own background, and it reads the colour,
 * not its alpha — so this must be an opaque value, not a 9% wash. `--soft-glass` is that value
 * in both themes, with the ink that reads on it.
 */
export const SOFT_GLASS = 'bg-[var(--soft-glass)] text-[var(--soft-glass-ink)]'

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('text-[10.5px] font-semibold tracking-[0.14em] text-[var(--text-faint)] uppercase', className)}>
      {children}
    </p>
  )
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn('h-px w-full bg-[var(--hairline)]', className)} />
}

/** A titled block inside a page: the label sits outside the card, as iOS groups do. */
export function Section({
  title,
  meta,
  action,
  children,
  className,
}: {
  title?: ReactNode
  meta?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('flex flex-col gap-2', className)}>
      {title ? (
        <div className="flex items-baseline gap-2 px-1">
          <h2 className="text-[12.5px] font-semibold tracking-[0.02em] text-[var(--text-soft)]">{title}</h2>
          {meta ? <span className="text-[11px] text-[var(--text-faint)]">{meta}</span> : null}
          <div className="ml-auto">{action}</div>
        </div>
      ) : null}
      {children}
    </section>
  )
}

/* ── Avatar ─────────────────────────────────────────────────────────────── */
const avatarSize = { xs: 24, sm: 30, md: 38, lg: 46, xl: 60 } as const

export function Avatar({
  initial,
  color,
  avatar,
  size = 'md',
  ring,
  dim,
  className,
}: {
  initial: string
  color: string
  /** 自定义头像（data URL）；为空时显示昵称首字。 */
  avatar?: string | null
  size?: keyof typeof avatarSize
  ring?: boolean
  dim?: boolean
  className?: string
}) {
  const px = avatarSize[size]
  return (
    <span
      aria-hidden
      className={cn('relative grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold text-white select-none', className)}
      style={{
        width: px,
        height: px,
        fontSize: Math.max(11, px * 0.4),
        background: `linear-gradient(150deg, ${color}, color-mix(in srgb, ${color} 52%, #05060a))`,
        boxShadow: ring ? `0 0 0 2px var(--background), 0 0 0 3.5px ${color}` : 'inset 0 1px 0 rgba(255,255,255,0.35)',
        opacity: dim ? 0.45 : 1,
      }}
    >
      {avatar ? <img src={avatar} alt="" className="size-full object-cover" /> : initial}
    </span>
  )
}

export function StatusDot({ tone, pulse }: { tone: 'good' | 'ok' | 'warn' | 'bad' | 'idle'; pulse?: boolean }) {
  const color = tone === 'idle' ? 'var(--text-faint)' : tone === 'warn' ? '#fbbf24' : PING_TONE_COLOR[tone]
  return (
    <span
      className={cn('inline-block size-[7px] shrink-0 rounded-full', pulse && 'live-dot')}
      style={{ background: color, color }}
    />
  )
}

/* ── Ping ───────────────────────────────────────────────────────────────── */
export function PingBars({ ping, className }: { ping: number; className?: string }) {
  const tone = pingTone(ping)
  const color = PING_TONE_COLOR[tone]
  const level = tone === 'good' ? 4 : tone === 'ok' ? 3 : 2
  return (
    <span className={cn('inline-flex items-end gap-[2.5px]', className)} aria-label={ping > 0 ? `延迟 ${ping} 毫秒` : '延迟未知'}>
      {[5, 8, 11, 14].map((h, i) => (
        <span
          key={h}
          className="w-[3px] rounded-[1px]"
          style={{ height: h, background: i < level ? color : 'color-mix(in srgb, var(--text-strong) 16%, transparent)' }}
        />
      ))}
    </span>
  )
}

/* ── Charts ─────────────────────────────────────────────────────────────── */
export function Sparkline({
  data,
  color,
  height = 48,
  fill = true,
  className,
}: {
  data: number[]
  color: string
  height?: number
  fill?: boolean
  className?: string
}) {
  const id = useId().replace(/:/g, '')
  const w = 100
  const max = Math.max(...data) * 1.08
  const min = Math.min(...data) * 0.92
  const pts = data.map((v, i) => {
    const x = (i / Math.max(1, data.length - 1)) * w
    const y = height - ((v - min) / Math.max(0.001, max - min)) * (height - 6) - 3
    return `${x.toFixed(2)},${y.toFixed(2)}`
  })
  return (
    <svg
      viewBox={`0 0 ${w} ${height}`}
      preserveAspectRatio="none"
      className={cn('w-full', className)}
      style={{ height }}
      aria-hidden
    >
      <defs>
        <linearGradient id={`sg-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.42" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill ? <polygon points={`0,${height} ${pts.join(' ')} ${w},${height}`} fill={`url(#sg-${id})`} /> : null}
      <polyline
        points={pts.join(' ')}
        fill="none"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

export function LineChart({
  series,
  height = 120,
  grid = 3,
  className,
}: {
  series: { data: number[]; color: string; label: string }[]
  height?: number
  grid?: number
  className?: string
}) {
  const id = useId().replace(/:/g, '')
  const w = 100
  const all = series.flatMap((s) => s.data)
  const max = Math.max(...all) * 1.12
  const min = Math.min(...all) * 0.8
  const span = Math.max(0.001, max - min)

  const paths = series.map((s, index) => {
    const points = s.data.map((value, i) => {
      const x = (i / Math.max(1, s.data.length - 1)) * w
      const y = height - ((value - min) / span) * (height - 10) - 5
      return `${x.toFixed(2)},${y.toFixed(2)}`
    })
    return { ...s, index, line: points.join(' '), area: `0,${height} ${points.join(' ')} ${w},${height}` }
  })

  return (
    <div className={cn('relative w-full', className)} style={{ height }}>
      <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
        <defs>
          {paths.map((path) => (
            <linearGradient key={path.label} id={`lc-${id}-${path.index}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={path.color} stopOpacity="0.3" />
              <stop offset="100%" stopColor={path.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {Array.from({ length: grid + 1 }).map((_, i) => (
          <line
            key={i}
            x1="0"
            x2={w}
            y1={(i / grid) * height}
            y2={(i / grid) * height}
            stroke="currentColor"
            strokeOpacity="0.08"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {paths.map((path) => (
          <g key={path.label}>
            <polygon points={path.area} fill={`url(#lc-${id}-${path.index})`} />
            <polyline
              points={path.line}
              fill="none"
              stroke={path.color}
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        ))}
      </svg>
    </div>
  )
}

/* ── Small pieces ───────────────────────────────────────────────────────── */
export function Chip({
  children,
  tone = 'quiet',
  className,
}: {
  children: ReactNode
  tone?: 'quiet' | 'good' | 'warn' | 'bad' | 'brand'
  className?: string
}) {
  const tones: Record<string, string> = {
    quiet: 'text-[var(--text-soft)] bg-[color-mix(in_srgb,var(--text-strong)_7%,transparent)]',
    good: 'text-emerald-600 dark:text-emerald-300 bg-emerald-500/12',
    warn: 'text-amber-600 dark:text-amber-300 bg-amber-500/14',
    bad: 'text-rose-600 dark:text-rose-300 bg-rose-500/14',
    brand: 'text-[var(--brand)] bg-[color-mix(in_srgb,var(--brand)_14%,transparent)]',
  }
  return (
    <span
      className={cn(
        'inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}

export function GameTile({ from, to, label, size = 44 }: { from: string; to: string; label: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center rounded-[13px] font-bold tracking-tight text-white/95"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(11, size * 0.27),
        background: `linear-gradient(145deg, ${from}, ${to})`,
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 6px 14px -8px rgba(0,0,0,0.7)',
      }}
    >
      {label}
    </span>
  )
}

export function KeyCap({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-[6px] border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_6%,transparent)] px-1.5 font-mono text-[10px] font-semibold text-[var(--text-soft)]">
      {children}
    </kbd>
  )
}

/** The input level meter. `level` is 0–1 and moves only when the mic hears something. */
export function Meter({
  bars = 32,
  level = 0.55,
  color = '#34d399',
  active = true,
  className,
}: {
  bars?: number
  level?: number
  color?: string
  active?: boolean
  className?: string
}) {
  return (
    <div className={cn('flex h-10 items-end gap-[3px]', className)} aria-hidden>
      {Array.from({ length: bars }).map((_, i) => {
        const seed = (i * 37) % 11
        const shape = 0.35 + (seed / 11) * 0.65
        return (
          <span
            key={i}
            className="level-bar w-full flex-1 rounded-[2px]"
            style={
              {
                height: '100%',
                background: `linear-gradient(to top, ${color}, color-mix(in srgb, ${color} 35%, transparent))`,
                '--level': active ? Math.min(1, level * shape * 1.5) : 0.12,
                transitionDelay: `${i * 8}ms`,
                opacity: active ? 0.6 + (seed / 11) * 0.4 : 0.25,
              } as CSSProperties
            }
          />
        )
      })}
    </div>
  )
}

/* ── Rows ───────────────────────────────────────────────────────────────── */

export function ListRow({
  leading,
  title,
  detail,
  trailing,
  onClick,
  chevron,
  className,
  dense,
}: {
  leading?: ReactNode
  title: ReactNode
  detail?: ReactNode
  trailing?: ReactNode
  onClick?: () => void
  chevron?: boolean
  className?: string
  dense?: boolean
}) {
  const interactive = Boolean(onClick)
  return (
    <div
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={onClick}
      onKeyDown={(event) => {
        if (!interactive) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onClick?.()
        }
      }}
      className={cn(
        'flex w-full items-center gap-3 rounded-2xl px-3 text-left',
        dense ? 'min-h-[44px] py-1.5' : 'min-h-[56px] py-2.5',
        interactive && 'tap cursor-pointer',
        className,
      )}
    >
      {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium text-[var(--text-strong)]">{title}</span>
        {detail ? <span className="mt-0.5 block truncate text-[11.5px] text-[var(--text-faint)]">{detail}</span> : null}
      </span>
      {trailing ? <span className="flex shrink-0 items-center gap-1.5">{trailing}</span> : null}
      {chevron ? <Chevron /> : null}
    </div>
  )
}

export function Chevron({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      className={cn('chevron size-4 shrink-0 text-[var(--text-faint)] transition-transform duration-150', className)}
    >
      <path d="M9 5.5 15.5 12 9 18.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A 44 px round control of the shell: plain, hairline, no glass — there are many of these. */
export function IconButton({
  label,
  children,
  onClick,
  className,
  tone = 'quiet',
}: {
  label: string
  children: ReactNode
  onClick?: () => void
  className?: string
  tone?: 'quiet' | 'brand' | 'danger'
}) {
  const tones = {
    quiet: 'text-[var(--text-soft)]',
    brand: 'text-[var(--brand)]',
    danger: 'text-rose-500 dark:text-rose-400',
  }
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        'tap grid size-11 shrink-0 place-items-center rounded-full border border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] [&_svg]:size-[18px]',
        tones[tone],
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Stat({
  label,
  value,
  unit,
  mono,
  className,
}: {
  label: string
  value: ReactNode
  unit?: string
  mono?: boolean
  className?: string
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <p className="text-[10px] tracking-[0.1em] text-[var(--text-faint)] uppercase">{label}</p>
      <p
        className={cn(
          'mt-1 truncate text-[13px] font-semibold text-[var(--text-strong)]',
          mono && 'font-mono text-[12.5px]',
        )}
      >
        {value}
        {unit ? <span className="ml-0.5 text-[10px] font-medium text-[var(--text-faint)]">{unit}</span> : null}
      </p>
    </div>
  )
}

export function StatGrid({ children, cols = 3 }: { children: ReactNode; cols?: 2 | 3 | 4 }) {
  const grid = { 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-2 sm:grid-cols-4' }
  return <div className={cn('grid gap-3', grid[cols])}>{children}</div>
}

export function EmptyState({ icon, title, detail }: { icon?: ReactNode; title: string; detail?: string }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-9 text-center">
      {icon ? <span className="mb-1 text-[var(--text-faint)] [&_svg]:size-7">{icon}</span> : null}
      <p className="text-[13.5px] font-medium text-[var(--text-soft)]">{title}</p>
      {detail ? <p className="max-w-[240px] text-[11.5px] leading-relaxed text-[var(--text-faint)]">{detail}</p> : null}
    </div>
  )
}

/** A row of chips that scrolls sideways when it overflows: filters, ranges, quick picks. */
export function ChipRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('strip py-0.5', className)}>{children}</div>
}

export function ChipButton({
  active,
  children,
  onClick,
}: {
  active?: boolean
  children: ReactNode
  onClick?: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'tap inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] font-medium whitespace-nowrap',
        active
          ? 'border-transparent bg-[color-mix(in_srgb,var(--brand)_18%,transparent)] text-[var(--brand)]'
          : 'border-[var(--panel-border)] text-[var(--text-soft)]',
      )}
    >
      {children}
    </button>
  )
}
