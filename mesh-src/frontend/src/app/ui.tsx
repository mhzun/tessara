import { useId, type ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { PING_TONE_COLOR, pingTone } from '@/data/catalog'

/* ── Panels: plain elements, not glass ───────────────────────────────────────
   The kit's glass belongs to the controls. A column, an inspector or a list is
   a plain panel with its own background and hairline. */
export function Panel({
  children,
  className,
  bodyClassName,
  as: Tag = 'section',
}: {
  children: ReactNode
  className?: string
  bodyClassName?: string
  as?: 'section' | 'aside' | 'div'
}) {
  return (
    <Tag
      className={cn(
        'flex min-h-0 flex-col rounded-[26px] border border-[var(--panel-border)] bg-[var(--panel)]',
        className,
      )}
    >
      <div className={cn('flex min-h-0 flex-1 flex-col', bodyClassName)}>{children}</div>
    </Tag>
  )
}

export function PanelHead({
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
    <div className={cn('flex shrink-0 items-center gap-3 px-5 pt-4 pb-3', className)}>
      <h2 className="text-[13px] font-semibold tracking-tight text-[var(--text-strong)]">{title}</h2>
      {meta ? <span className="text-[11px] font-medium text-[var(--text-faint)]">{meta}</span> : null}
      <div className="ml-auto flex items-center gap-2">{actions}</div>
    </div>
  )
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('text-[10px] font-semibold tracking-[0.16em] text-[var(--text-faint)] uppercase', className)}>
      {children}
    </p>
  )
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn('h-px w-full bg-[var(--hairline)]', className)} />
}

/* ── Avatar ─────────────────────────────────────────────────────────────── */
const avatarSize = { xs: 22, sm: 28, md: 36, lg: 44, xl: 56 } as const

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
        fontSize: Math.max(10, px * 0.4),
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
    <span className={cn('inline-flex items-end gap-[2.5px]', className)} aria-label={`延迟 ${ping} 毫秒`}>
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

/* ── Sparkline / area chart ─────────────────────────────────────────────── */
export function Sparkline({
  data,
  color,
  height = 56,
  fill = true,
  strokeWidth = 1.6,
  className,
}: {
  data: number[]
  color: string
  height?: number
  fill?: boolean
  strokeWidth?: number
  className?: string
}) {
  const id = useId().replace(/:/g, '')
  const w = 100
  const max = Math.max(...data) * 1.08
  const min = Math.min(...data) * 0.92
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * w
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
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

/* ── Two-series line chart ──────────────────────────────────────────────── */
export function LineChart({
  series,
  height = 140,
  grid = 4,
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
    return {
      ...s,
      index,
      line: points.join(' '),
      area: `0,${height} ${points.join(' ')} ${w},${height}`,
    }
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
      <div className="pointer-events-none absolute inset-y-0 right-0 flex flex-col justify-between py-0.5 pl-2 text-[9px] text-[var(--text-faint)]">
        <span>{max.toFixed(0)}</span>
        <span>{(max / 2).toFixed(0)}</span>
        <span>0</span>
      </div>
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
    good: 'text-emerald-500 dark:text-emerald-300 bg-emerald-500/12',
    warn: 'text-amber-600 dark:text-amber-300 bg-amber-500/12',
    bad: 'text-rose-600 dark:text-rose-300 bg-rose-500/12',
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

export function GameTile({ from, to, label, size = 40 }: { from: string; to: string; label: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center rounded-[13px] text-[11px] font-bold tracking-tight text-white/95"
      style={{
        width: size,
        height: size,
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

/** 真实电平表：条的轮廓固定，电平以下的条点亮，接近满刻度的条换成警示色。 */
export function LevelMeter({ level, bars = 44, color = '#34d399' }: { level: number; bars?: number; color?: string }) {
  return (
    <div className="flex h-9 items-end gap-[3px]" role="meter" aria-label="输入电平" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level)}>
      {Array.from({ length: bars }).map((_, i) => {
        const seed = (i * 37) % 11
        const height = 0.34 + 0.66 * Math.sin(Math.PI * Math.min(1, (i / (bars - 1)) * 1.1)) * (0.72 + (seed / 11) * 0.28)
        const threshold = ((i + 1) / bars) * 100
        const lit = level >= threshold
        return (
          <span
            key={i}
            className="meter-cell w-full flex-1 rounded-[2px]"
            style={{
              height: `${Math.round(height * 100)}%`,
              background: lit ? (threshold > 86 ? '#fbbf24' : color) : 'color-mix(in srgb, var(--text-strong) 14%, transparent)',
              opacity: lit ? 0.6 + (seed / 11) * 0.4 : 1,
            }}
          />
        )
      })}
    </div>
  )
}

export function Row({
  children,
  className,
  onClick,
}: {
  children: ReactNode
  className?: string
  onClick?: () => void
}) {
  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors',
        onClick && 'cursor-pointer hover:bg-[color-mix(in_srgb,var(--text-strong)_5%,transparent)]',
        className,
      )}
      onClick={onClick}
    >
      {children}
    </div>
  )
}

export function FieldLabel({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[12px] font-medium text-[var(--text-soft)]">{children}</span>
      {hint ? <span className="font-mono text-[11px] text-[var(--text-faint)]">{hint}</span> : null}
    </div>
  )
}
