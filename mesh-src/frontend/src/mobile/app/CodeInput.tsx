import { useRef, useState } from 'react'

import { cn } from '@/lib/utils'
import { haptic } from '@/lib/device'

/** 房间码长度：4 段 × 4 位。 */
const LENGTH = 16

/**
 * 房间码输入框：16 个格子盖在一个真实输入框上。
 *
 * 输入框透明并铺满格子，所以系统键盘、粘贴、关闭自动纠错、光标与读屏都照常工作——格子只是
 * 把它装的内容画出来。16 个独立输入框会破坏粘贴、跨分隔符退格与自动填充，所以只用一个。
 * 手机上排成两行（每行两段），平板上排成一行。
 */
export function CodeInput({
  value,
  onChange,
  onSubmit,
  autoFocus,
  invalid,
}: {
  /** 已经输入的字符（不含分隔符）。 */
  value: string
  onChange: (next: string) => void
  onSubmit?: () => void
  autoFocus?: boolean
  invalid?: boolean
}) {
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const chars = value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, LENGTH)
    .split('')
  const active = Math.min(chars.length, LENGTH - 1)

  return (
    <div className="relative select-none">
      <div className="flex flex-col gap-2 md:flex-row md:gap-3" aria-hidden>
        {[0, 1].map((row) => (
          <div key={row} className="flex flex-1 items-center gap-2 md:gap-3">
            {[0, 1].map((group) => (
              <div key={group} className="flex flex-1 items-center gap-1.5">
                {Array.from({ length: 4 }).map((_, offset) => {
                  const index = row * 8 + group * 4 + offset
                  const char = chars[index]
                  const isActive = focused && index === active
                  return (
                    <span
                      key={index}
                      data-filled={Boolean(char)}
                      data-active={isActive}
                      className={cn(
                        'code-box grid h-[46px] flex-1 place-items-center rounded-[12px] border font-mono text-[18px] font-semibold',
                        'border-[var(--panel-border)] bg-[color-mix(in_srgb,var(--text-strong)_4%,transparent)] text-[var(--text-strong)]',
                        invalid && 'border-rose-500/60',
                      )}
                    >
                      {char ?? (isActive ? <span className="code-caret h-5 w-px bg-[var(--brand)]" /> : null)}
                    </span>
                  )
                })}
                {group === 0 ? <span className="w-1 shrink-0 text-center text-[12px] text-[var(--text-faint)]">-</span> : null}
              </div>
            ))}
            {row === 0 ? (
              <span className="hidden w-1 shrink-0 text-center text-[12px] text-[var(--text-faint)] md:inline">-</span>
            ) : null}
          </div>
        ))}
      </div>

      <input
        ref={input}
        value={chars.join('')}
        onChange={(event) => {
          const next = event.target.value
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
            .slice(0, LENGTH)
          if (next.length > chars.length) haptic('light')
          onChange(next)
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onSubmit?.()
        }}
        autoFocus={autoFocus}
        inputMode="text"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        aria-label="房间码，16 位字母与数字"
        className="absolute inset-0 h-full w-full cursor-text rounded-[14px] text-transparent caret-transparent opacity-0 outline-none"
      />
    </div>
  )
}
