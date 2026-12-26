import { useEffect, useState } from 'react'

/** 媒体查询（SSR 安全）：窗口尺寸或横竖屏变化时重新求值。 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined') return false
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    const mql = window.matchMedia(query)
    const onChange = () => setMatches(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])

  return matches
}

/** `md` 及以上：底部导航栏换成侧边栏，页面可以排第二列。 */
export const useTablet = () => useMediaQuery('(min-width: 768px)')

/** 设备是否真的能震动；桌面浏览器返回 false。 */
export const canHaptic = () => typeof navigator !== 'undefined' && 'vibrate' in navigator

export type Haptic = 'light' | 'medium' | 'success' | 'warning'

const PATTERNS: Record<Haptic, number | number[]> = {
  light: 8,
  medium: 18,
  success: [10, 40, 14],
  warning: [22, 60, 22],
}

/** 指尖下的一次短震；平台没有触觉反馈时静默。 */
export function haptic(kind: Haptic = 'light') {
  if (!canHaptic()) return
  try {
    navigator.vibrate(PATTERNS[kind])
  } catch {
    /* 个别版本的 iOS Safari 会抛错：触觉反馈从来不是必需的。 */
  }
}
