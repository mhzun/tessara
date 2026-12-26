/**
 * 本机身份：不需要登录，昵称、头像与设备名都只存在这台机器上。
 * `id` 是随机生成的 8 位好友码，房间心跳与好友系统用它认人（没有鉴权，只为联机方便）。
 */
import { ALPHABET } from './config'
import { readJson, writeJson } from './storage'

export interface Profile {
  /** 好友码：8 位字符，别人用它加你为好友。 */
  id: string
  name: string
  color: string
  /** 自定义头像（data URL）；为空时用昵称首字 + 颜色。 */
  avatar: string | null
  device: string
}

export const AVATAR_COLORS = ['#7c9cff', '#8b7bff', '#f472b6', '#34d399', '#fbbf24', '#22d3ee']

export const NAME_MIN = 2
export const NAME_MAX = 16

const STORAGE_KEY = 'profile'

export function randomCode(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  let out = ''
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] % ALPHABET.length]
  return out
}

function defaultName(id: string): string {
  return `玩家${id.slice(0, 4)}`
}

export function loadProfile(): Profile {
  const stored = readJson<Partial<Profile> | null>(STORAGE_KEY, null)
  const id = stored?.id && /^[A-Z2-9]{8}$/.test(stored.id) ? stored.id : randomCode(8)
  const color = stored?.color && AVATAR_COLORS.includes(stored.color) ? stored.color : AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]
  const profile: Profile = {
    id,
    name: stored?.name?.trim() || defaultName(id),
    color,
    avatar: stored?.avatar ?? null,
    device: stored?.device || '浏览器',
  }
  if (!stored || stored.id !== profile.id) saveProfile(profile)
  return profile
}

export function saveProfile(profile: Profile): void {
  writeJson(STORAGE_KEY, profile)
}

/** 头像上的字：取昵称的第一个字符（ emoji / 汉字 / 字母都按一个字符算）。 */
export function initialOf(name: string): string {
  const trimmed = name.trim()
  return trimmed ? Array.from(trimmed)[0].toUpperCase() : '?'
}

/** 昵称校验：返回错误文案，合法时返回 null。 */
export function validateName(name: string): string | null {
  const length = Array.from(name.trim()).length
  if (length < NAME_MIN) return `昵称至少 ${NAME_MIN} 个字符`
  if (length > NAME_MAX) return `昵称最多 ${NAME_MAX} 个字符`
  return null
}

/** 把图片压到给定最长边并转成 JPEG data URL，避免几 MB 的原图进本地存储。 */
export async function compressImage(file: Blob, maxEdge = 512, quality = 0.86): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas 2d 不可用')
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', quality)
}
