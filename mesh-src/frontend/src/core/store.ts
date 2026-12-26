/** 极简状态仓库：get / set / subscribe，React 侧用 useSyncExternalStore 订阅。 */
import { useCallback, useRef, useSyncExternalStore } from 'react'

export interface Store<T> {
  get: () => T
  set: (patch: Partial<T> | ((state: T) => Partial<T>)) => void
  subscribe: (listener: () => void) => () => void
}

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set: (patch) => {
      const next = typeof patch === 'function' ? patch(state) : patch
      state = { ...state, ...next }
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

function shallow<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false
  const keysA = Object.keys(a) as (keyof T)[]
  const keysB = Object.keys(b) as (keyof T)[]
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) if (!Object.is(a[key], b[key])) return false
  return true
}

/**
 * 订阅仓库的一个切片。切片按浅比较去重：选择器每次返回新对象也不会让组件在每次渲染时重画。
 */
export function useStore<T extends object, S>(store: Store<T>, selector: (state: T) => S): S {
  const cache = useRef<{ value: S; has: boolean }>({ value: undefined as S, has: false })
  const getSnapshot = useCallback(() => {
    const next = selector(store.get())
    if (cache.current.has && shallow(cache.current.value, next)) return cache.current.value
    cache.current = { value: next, has: true }
    return next
  }, [store, selector])
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot)
}
