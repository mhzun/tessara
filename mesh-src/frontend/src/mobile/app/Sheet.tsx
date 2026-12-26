import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { GlassCard } from '@/components/liquid-glass'
import { cn } from '@/lib/utils'

import { haptic } from '@/lib/device'

/**
 * A bottom sheet.
 *
 * On a phone everything secondary is a sheet: filters, device pickers, a room's
 * details, an editor. It is a real overlay (portal, scrim, focus kept inside,
 * body locked) rather than a popover, because a popover anchored to a thumb
 * ends up under the thumb.
 *
 * Drag it down to dismiss: the handle follows the finger, and letting go past
 * 90 px (or with a flick) closes it. On a tablet it becomes a centred card —
 * `md:` puts it in the middle with the same glass, since a sheet 800 px wide at
 * the bottom edge reads as a mistake.
 */
export function Sheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'auto',
  dismissible = true,
}: {
  open: boolean
  onClose: () => void
  title?: ReactNode
  description?: ReactNode
  children: ReactNode
  footer?: ReactNode
  /** `auto` hugs its content; `tall` takes 82% of the screen for lists. */
  size?: 'auto' | 'tall'
  dismissible?: boolean
}) {
  const [closing, setClosing] = useState(false)
  const [drag, setDrag] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const start = useRef<{ y: number; t: number } | null>(null)

  const close = useCallback(() => {
    if (!dismissible) return
    haptic('light')
    setClosing(true)
    window.setTimeout(() => {
      setClosing(false)
      setDrag(0)
      onClose()
    }, 200)
  }, [dismissible, onClose])

  /* Lock the page behind the sheet, and give Escape a way out (a keyboard on a tablet). */
  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', onKey)
    }
  }, [open, close])

  if (!open) return null

  const onPointerDown = (event: React.PointerEvent) => {
    if (!dismissible) return
    start.current = { y: event.clientY, t: performance.now() }
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: React.PointerEvent) => {
    if (!start.current) return
    const delta = event.clientY - start.current.y
    setDrag(Math.max(0, delta))
  }

  const onPointerUp = () => {
    if (!start.current) return
    const elapsed = performance.now() - start.current.t
    const velocity = drag / Math.max(1, elapsed)
    const flick = velocity > 0.55 && drag > 24
    start.current = null
    if (drag > 90 || flick) close()
    else setDrag(0)
  }

  return createPortal(
    <div className="fixed inset-0 z-[70] flex flex-col justify-end md:items-center md:justify-center">
      <button
        type="button"
        aria-label="关闭"
        data-closing={closing}
        onClick={close}
        className="sheet-scrim absolute inset-0 bg-black/45 backdrop-blur-[2px] md:bg-black/35"
      />

      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : '面板'}
        data-closing={closing}
        className={cn(
          'sheet-panel relative mx-auto w-full max-w-[520px] md:max-w-[440px]',
          'md:px-0',
        )}
        style={{ transform: drag ? `translate3d(0, ${drag}px, 0)` : undefined, transition: drag ? 'none' : undefined }}
      >
        <GlassCard
          className={cn(
            'flex flex-col overflow-hidden rounded-t-[28px] rounded-b-none',
            'md:rounded-[28px]',
            size === 'tall' ? 'max-h-[84dvh]' : 'max-h-[88dvh]',
          )}
        >
          <div
            className="shrink-0 touch-none px-4 pt-2.5"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <div className="mx-auto h-1 w-9 rounded-full bg-[color-mix(in_srgb,var(--text-strong)_22%,transparent)] md:hidden" />
            {title ? (
              <div className="mt-2.5 flex items-start gap-2 pb-1">
                <div className="min-w-0 flex-1">
                  <h2 className="text-[16px] leading-tight font-semibold tracking-tight">{title}</h2>
                  {description ? (
                    <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-soft)]">{description}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label="关闭面板"
                  onClick={close}
                  className="tap grid size-8 shrink-0 place-items-center rounded-full bg-[color-mix(in_srgb,var(--text-strong)_8%,transparent)] text-[var(--text-soft)]"
                >
                  <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
                    <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1">{children}</div>

          {footer ? (
            <div
              className="shrink-0 border-t border-[var(--hairline)] px-4 py-3"
              style={{ paddingBottom: 'max(12px, var(--safe-bottom))' }}
            >
              {footer}
            </div>
          ) : (
            <div style={{ height: 'max(10px, var(--safe-bottom))' }} className="shrink-0" />
          )}
        </GlassCard>
      </div>
    </div>,
    document.body,
  )
}

/** A confirm sheet: destructive answers are red words on the soft button, as on iOS. */
export function ConfirmSheet({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  cancelLabel = '取消',
  destructive,
  onConfirm,
}: {
  open: boolean
  onClose: () => void
  title: string
  description: string
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  onConfirm: () => void
}) {
  return (
    <Sheet open={open} onClose={onClose} title={title} description={description}>
      <div className="flex flex-col gap-2 pb-1">
        <button
          type="button"
          onClick={() => {
            haptic(destructive ? 'warning' : 'success')
            onConfirm()
            onClose()
          }}
          className={cn(
            'tap flex h-12 items-center justify-center rounded-2xl text-[15px] font-semibold',
            destructive
              ? 'bg-rose-500/14 text-rose-500 dark:text-rose-400'
              : 'bg-[color-mix(in_srgb,var(--brand)_16%,transparent)] text-[var(--brand)]',
          )}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="tap flex h-12 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--text-strong)_7%,transparent)] text-[15px] font-semibold text-[var(--text-strong)]"
        >
          {cancelLabel}
        </button>
      </div>
    </Sheet>
  )
}
