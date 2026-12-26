/**
 * 与 C# 引擎（MeshEngine.Framing）逐字节一致的线协议：中继帧头、内层帧类型、RTP 头、隧道帧。
 */

export const FRAME_AUDIO = 1
export const FRAME_TUNNEL = 2
export const FRAME_CTRL = 3

export const RTP_PAYLOAD_TYPE_OPUS = 111
const RTP_HEADER_SIZE = 12

/** 中继帧：0xAA 0x55 | 类型 1B | 长度 2B 大端 | 负载。 */
export function wrapRelay(kind: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(5 + payload.length)
  frame[0] = 0xaa
  frame[1] = 0x55
  frame[2] = kind
  frame[3] = (payload.length >> 8) & 0xff
  frame[4] = payload.length & 0xff
  frame.set(payload, 5)
  return frame
}

export function unwrapRelay(frame: Uint8Array): { kind: number; payload: Uint8Array } | null {
  if (frame.length < 5 || frame[0] !== 0xaa || frame[1] !== 0x55) return null
  const length = (frame[3] << 8) | frame[4]
  if (frame.length < 5 + length) return null
  return { kind: frame[2], payload: frame.subarray(5, 5 + length) }
}

export function packRtp(
  payloadType: number,
  sequence: number,
  timestamp: number,
  ssrc: number,
  payload: Uint8Array,
): Uint8Array {
  const packet = new Uint8Array(RTP_HEADER_SIZE + payload.length)
  packet[0] = 0x80
  packet[1] = payloadType & 0x7f
  packet[2] = (sequence >> 8) & 0xff
  packet[3] = sequence & 0xff
  packet[4] = (timestamp >>> 24) & 0xff
  packet[5] = (timestamp >>> 16) & 0xff
  packet[6] = (timestamp >>> 8) & 0xff
  packet[7] = timestamp & 0xff
  packet[8] = (ssrc >>> 24) & 0xff
  packet[9] = (ssrc >>> 16) & 0xff
  packet[10] = (ssrc >>> 8) & 0xff
  packet[11] = ssrc & 0xff
  packet.set(payload, RTP_HEADER_SIZE)
  return packet
}

export function unpackRtp(
  packet: Uint8Array,
): { sequence: number; timestamp: number; ssrc: number; payload: Uint8Array } | null {
  if (packet.length < RTP_HEADER_SIZE || (packet[0] & 0xc0) !== 0x80) return null
  const headerLength = RTP_HEADER_SIZE + (packet[0] & 0x0f) * 4
  if (packet.length < headerLength) return null
  return {
    sequence: (packet[2] << 8) | packet[3],
    timestamp: ((packet[4] << 24) | (packet[5] << 16) | (packet[6] << 8) | packet[7]) >>> 0,
    ssrc: ((packet[8] << 24) | (packet[9] << 16) | (packet[10] << 8) | packet[11]) >>> 0,
    payload: packet.subarray(headerLength),
  }
}

/* ── 隧道帧：[streamId 4B 大端][op 1B][数据] ─────────────────────────────── */

export const TUNNEL_OP_OPEN = 1
export const TUNNEL_OP_DATA = 2
export const TUNNEL_OP_CLOSE = 3
export const TUNNEL_OP_OPEN_ACK = 4
/** 单块上限，与引擎的 TunnelFrame.MaxChunk 一致。 */
export const TUNNEL_MAX_CHUNK = 16 * 1024

export function packTunnel(streamId: number, op: number, data: Uint8Array): Uint8Array {
  const frame = new Uint8Array(5 + data.length)
  frame[0] = (streamId >>> 24) & 0xff
  frame[1] = (streamId >>> 16) & 0xff
  frame[2] = (streamId >>> 8) & 0xff
  frame[3] = streamId & 0xff
  frame[4] = op
  frame.set(data, 5)
  return frame
}

export function unpackTunnel(frame: Uint8Array): { streamId: number; op: number; data: Uint8Array } | null {
  if (frame.length < 5) return null
  return {
    streamId: ((frame[0] << 24) | (frame[1] << 16) | (frame[2] << 8) | frame[3]) >>> 0,
    op: frame[4],
    data: frame.subarray(5),
  }
}
