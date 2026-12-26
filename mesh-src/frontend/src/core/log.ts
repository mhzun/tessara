/** 内存里的滚动日志：界面时间轴与诊断包都读它，不含任何密钥。 */
export interface LogEntry {
  ts: string
  level: 'info' | 'warn' | 'error'
  message: string
}

const MAX_ENTRIES = 500
const entries: LogEntry[] = []
const listeners = new Set<() => void>()

export function log(level: LogEntry['level'], message: string): void {
  entries.push({ ts: new Date().toISOString(), level, message })
  if (entries.length > MAX_ENTRIES) entries.shift()
  for (const listener of listeners) listener()
}

export function getLog(): LogEntry[] {
  return entries.slice()
}

export function clearLog(): void {
  entries.length = 0
  for (const listener of listeners) listener()
}

export function subscribeLog(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function exportLog(): string {
  return JSON.stringify({ exportedAt: new Date().toISOString(), entries }, null, 2)
}
