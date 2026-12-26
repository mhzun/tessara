/**
 * 两个中继端点：自建后端（Docker 镜像或反代后面，默认同源）、Cloudflare Worker。
 * 地址在启动时从后端 /v1/config 读一次（见 actions.refreshBackend），所以同一份构建在哪个服务器上都能用。
 */
import { apiBase, RELAY_BASE } from './config'

export type EndpointId = 'self' | 'cf'

/** 基地址；空串表示没有配置这个端点（界面不显示它，链路也不会去连它）。 */
export const endpoints: Record<EndpointId, string> = { self: apiBase(), cf: RELAY_BASE }

export const ENDPOINT_LABEL: Record<EndpointId, string> = { self: '自建', cf: 'Cloudflare' }

/** 后端下发的端点覆盖构建时的值（只在给了非空地址时覆盖）。 */
export function setEndpoints(next: Partial<Record<EndpointId, string>> | null | undefined): void {
  for (const id of Object.keys(endpoints) as EndpointId[]) {
    const value = next?.[id]
    if (typeof value === 'string' && value.trim()) endpoints[id] = value.trim().replace(/\/+$/, '')
  }
}

/** 自建端点总是可用（空串表示与页面同源）；Worker 只有配置了地址才算有。 */
/** 浏览器里可能留着旧版本存下的端点名（比如已经下线的那个）：不认识的端点一律当作没配置，链路会按「自动」回落。 */
export const configured = (id: EndpointId): boolean => id === 'self' || (id in endpoints && endpoints[id] !== '')

/** HTTP 基地址：ws(s) 换成 http(s)；空串（自建同源）保持空串。 */
export function httpBase(base: string): string {
  return base.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:')
}

/** WebSocket 基地址：http(s) 换成 ws(s)；空串（自建同源）用当前页面的源。 */
export function wsBase(base: string): string {
  if (!base) return `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`
  return base.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')
}

/** 「自动」与手动选择时的尝试顺序：未配置的端点跳过；选中的端点没配置就按「自动」走。 */
export function endpointOrder(preference: 'auto' | EndpointId): EndpointId[] {
  const wanted: EndpointId[] = preference === 'auto' ? ['self', 'cf'] : [preference]
  const usable = wanted.filter(configured)
  return usable.length > 0 ? usable : (['self', 'cf'] as EndpointId[]).filter(configured)
}

/** 给人看的地址：同源的自建显示主机名。 */
export function endpointAddress(id: EndpointId): string {
  const base = endpoints[id]
  if (base) return base
  return id === 'self' ? window.location.host : ''
}
