/** 页面路由：hash 路由 `#/lobby`、`#/room`、`#/tunnel`、`#/voice`、`#/settings`。 */
export type Route = 'lobby' | 'room' | 'tunnel' | 'voice' | 'settings'

export const ROUTES: Route[] = ['lobby', 'room', 'tunnel', 'voice', 'settings']

export function readRoute(): Route {
  if (typeof window === 'undefined') return 'lobby'
  const raw = window.location.hash.replace(/^#\/?/, '')
  return (ROUTES as string[]).includes(raw) ? (raw as Route) : 'lobby'
}
