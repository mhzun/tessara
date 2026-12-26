/**
 * 浏览器侧的端到端帧保护，与 MeshEngine.Crypto.MeshCrypto 逐字节一致：
 * ECDH(P-256) → HKDF-SHA256（salt = 完整房间码）→ AES-256-GCM，按方向派生密钥；
 * 每帧带 8 字节大端计数器，它同时是 nonce 的修正量与被认证的附加数据。
 */

const encoder = new TextEncoder()

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function counterBytes(counter: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(8)
  let value = BigInt(counter)
  for (let i = 7; i >= 0; i--) {
    bytes[i] = Number(value & 0xffn)
    value >>= 8n
  }
  return bytes
}

function readCounter(frame: Uint8Array): number {
  let value = 0n
  for (let i = 0; i < 8; i++) value = (value << 8n) | BigInt(frame[i])
  return Number(value)
}

/** nonce = 12 字节 salt，最后 8 字节与计数器异或。 */
function buildNonce(salt: Uint8Array, counter: Uint8Array): Uint8Array<ArrayBuffer> {
  const nonce = new Uint8Array(12)
  nonce.set(salt)
  for (let i = 0; i < 8; i++) nonce[4 + i] ^= counter[i]
  return nonce
}

export async function generateKeyPair(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])) as CryptoKeyPair
}

/** SPKI 的 base64，与 C# 引擎 hello 里的编码相同。 */
export async function exportPublicKey(key: CryptoKey): Promise<string> {
  return toBase64(new Uint8Array(await crypto.subtle.exportKey('spki', key)))
}

export function importPublicKey(base64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('spki', fromBase64(base64), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
}

export class MeshCrypto {
  private sendCounter = 0
  private highest = 0
  private readonly seen = new Set<number>()

  private constructor(
    private readonly sendKey: CryptoKey,
    private readonly receiveKey: CryptoKey,
    private readonly sendSalt: Uint8Array,
    private readonly receiveSalt: Uint8Array,
  ) {}

  static async create(
    privateKey: CryptoKey,
    peerPublicKey: CryptoKey,
    roomCode: string,
    isHost: boolean,
  ): Promise<MeshCrypto> {
    // WebCrypto 返回共享点的 x 坐标，引擎侧用 DeriveRawSecretAgreement 取的也是它。
    const shared = new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'ECDH', public: peerPublicKey }, privateKey, 256),
    )
    const salt = encoder.encode(`mesh-v1|${roomCode}`)
    const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits'])
    const derive = async (info: string, length: number): Promise<Uint8Array<ArrayBuffer>> =>
      new Uint8Array(
        await crypto.subtle.deriveBits(
          { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(info) },
          hkdf,
          length * 8,
        ),
      )

    const [hostToGuest, guestToHost, hostToGuestSalt, guestToHostSalt] = await Promise.all([
      derive('mesh/v1/aead/host->guest', 32),
      derive('mesh/v1/aead/guest->host', 32),
      derive('mesh/v1/nonce/host->guest', 12),
      derive('mesh/v1/nonce/guest->host', 12),
    ])
    const importAes = (raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> =>
      crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const [hostToGuestKey, guestToHostKey] = await Promise.all([importAes(hostToGuest), importAes(guestToHost)])

    return isHost
      ? new MeshCrypto(hostToGuestKey, guestToHostKey, hostToGuestSalt, guestToHostSalt)
      : new MeshCrypto(guestToHostKey, hostToGuestKey, guestToHostSalt, hostToGuestSalt)
  }

  /** 线格式：[计数器 8B 大端][密文][标签 16B]，AAD = 计数器字节。 */
  async seal(plaintext: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
    const counter = ++this.sendCounter
    const aad = counterBytes(counter)
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: buildNonce(this.sendSalt, aad), additionalData: aad, tagLength: 128 },
        this.sendKey,
        plaintext,
      ),
    )
    const frame = new Uint8Array(8 + sealed.length)
    frame.set(aad, 0)
    frame.set(sealed, 8)
    return frame
  }

  /** 认证失败或落在重放窗口之外的帧一律返回 null。 */
  async open(frame: Uint8Array): Promise<Uint8Array<ArrayBuffer> | null> {
    if (frame.length < 24) return null
    const counter = readCounter(frame)
    if (!this.acceptCounter(counter)) return null

    // 传给 WebCrypto 的两段各拷一份：subarray 的缓冲区类型是 ArrayBufferLike，不是 BufferSource。
    const aad = frame.slice(0, 8)
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: buildNonce(this.receiveSalt, aad), additionalData: aad, tagLength: 128 },
          this.receiveKey,
          frame.slice(8),
        ),
      )
    } catch {
      return null
    }
  }

  private acceptCounter(counter: number): boolean {
    if (counter > this.highest) this.highest = counter
    if (this.seen.has(counter)) return false
    if (this.highest - counter > 256) return false
    this.seen.add(counter)
    if (this.seen.size > 1024) {
      for (const value of this.seen) {
        if (this.highest - value > 256) this.seen.delete(value)
      }
    }
    return true
  }
}
