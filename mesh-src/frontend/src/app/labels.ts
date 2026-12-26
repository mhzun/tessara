/** 链路与信令的展示文案，界面各处共用。 */
import type { PathKind } from '@/core/api'
import type { DirectInfo } from '@/core/direct'
import type { SignalingKind } from '@/core/signaling'

export function pathLabel(path: PathKind | string): string {
  switch (path) {
    case 'P2P':
      return 'P2P 直连'
    case 'Relay(CF)':
      return 'CF 中继'
    case 'Relay(Self)':
      return '自建中继'
    case 'Relay(TURN)':
      return 'TURN 中继'
    default:
      return '未连接'
  }
}

/** 直连通道（WebRTC DataChannel）的一行状态。 */
export function directLabel(direct: DirectInfo | undefined): string {
  if (!direct) return '未启用'
  switch (direct.state) {
    case 'open':
      return direct.lan ? '局域网直连' : 'P2P 直连'
    case 'connecting':
      return '直连协商中'
    case 'failed':
      return '直连不可用'
    default:
      return '未启用'
  }
}

/** 链路当前路径：走直连时显示得更具体（局域网直连 / P2P 直连）。 */
export function linkLabel(link: { path: PathKind | string; direct?: DirectInfo }): string {
  if (link.path === 'P2P' && link.direct?.state === 'open') return directLabel(link.direct)
  return pathLabel(link.path)
}

export function signalingLabel(kind: SignalingKind | string): string {
  switch (kind) {
    case 'cf':
      return 'Cloudflare'
    case 'self':
      return '自建'
    case 'http':
      return 'HTTP 轮询'
    default:
      return '未连接'
  }
}

export function rttTone(rtt: number): 'good' | 'ok' | 'bad' | 'idle' {
  if (rtt <= 0) return 'idle'
  if (rtt <= 35) return 'good'
  if (rtt <= 90) return 'ok'
  return 'bad'
}

export const CRYPTO_SUITE = 'ECDH-P256 → HKDF-SHA256 → AES-256-GCM'
