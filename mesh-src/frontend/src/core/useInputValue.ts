import { useCallback, useRef, useState } from 'react'

/**
 * 输入框的值：既进 React 状态（用于显示），也同步记在 ref 里。
 *
 * 动作触发时（例如粘贴房间码后立刻点「加入房间」），React 状态可能还没提交，
 * 闭包里拿到的还是旧值；ref 在 `onValueChange` 里同步更新，读它永远是用户刚输入的内容。
 */
export function useInputValue(initial = '') {
  const [value, setValue] = useState(initial)
  const ref = useRef(initial)
  const update = useCallback((next: string) => {
    ref.current = next
    setValue(next)
  }, [])
  return [value, update, ref] as const
}
