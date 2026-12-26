/** 游戏目录与展示用的常量（不是演示数据：这里只有静态目录）。 */
import type { Game, GameId } from './types'

export const GAMES: Game[] = [
  { id: 'eldenring', name: '艾尔登法环', short: 'ER', from: '#c9a227', to: '#6b4f12', transport: 'p2p', exe: 'eldenring.exe', defaultPort: 27015 },
  { id: 'ittakestwo', name: '双人成行', short: 'IT2', from: '#7c5cff', to: '#3b2a8c', transport: 'p2p', exe: 'ItTakesTwo.exe' },
  { id: 'stardew', name: '星露谷物语', short: 'SDV', from: '#7bc96f', to: '#2f6b3a', transport: 'lan', exe: 'Stardew Valley.exe', defaultPort: 24642 },
  { id: 'terraria', name: '泰拉瑞亚', short: 'TR', from: '#4cc9f0', to: '#1d5f7a', transport: 'lan', exe: 'Terraria.exe', defaultPort: 7777 },
  { id: 'minecraft', name: '我的世界', short: 'MC', from: '#79c47a', to: '#3a6b32', transport: 'lan', exe: 'javaw.exe', defaultPort: 25565 },
  { id: 'l4d2', name: '求生之路 2', short: 'L4D2', from: '#d9534f', to: '#6b1f1d', transport: 'lan', exe: 'left4dead2.exe', defaultPort: 27015 },
  { id: 'dontstarve', name: '饥荒：联机版', short: 'DST', from: '#b08968', to: '#4a3324', transport: 'lan', exe: 'dontstarve_steam.exe', defaultPort: 10999 },
  { id: 'palworld', name: '幻兽帕鲁', short: 'PW', from: '#5ec8d8', to: '#1f5a66', transport: 'dedicated', exe: 'Palworld-Win64-Shipping.exe', defaultPort: 8211 },
  { id: 'deeprock', name: '深岩银河', short: 'DRG', from: '#e0a33e', to: '#5e3c10', transport: 'p2p', exe: 'FSD-Win64-Shipping.exe' },
  { id: 'sonsforest', name: '森林之子', short: 'SOTF', from: '#8aa17b', to: '#33402c', transport: 'p2p', exe: 'SonsOfTheForest.exe' },
]

/** 目录里的游戏；没指定游戏时返回一个占位条目。 */
export const NO_GAME: Game = { id: 'eldenring', name: '未指定游戏', short: '··', from: '#64748b', to: '#1e293b', transport: 'lan' }

export function gameById(id: GameId | string | null | undefined): Game {
  if (!id) return NO_GAME
  return GAMES.find((game) => game.id === id) ?? NO_GAME
}

export function pingTone(ping: number): 'good' | 'ok' | 'bad' {
  if (ping <= 35) return 'good'
  if (ping <= 90) return 'ok'
  return 'bad'
}

export const PING_TONE_COLOR: Record<'good' | 'ok' | 'bad', string> = {
  good: '#34d399',
  ok: '#fbbf24',
  bad: '#f87171',
}

/** 房间码展示成 4 段 × 4 位；好友码是 8 位，4+4 展示。 */
export function prettyCode(code: string): string {
  const chars = code.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return chars.replace(/(.{4})(?=.)/g, '$1-')
}

export function clockTime(date = new Date()): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function clockSeconds(date = new Date()): string {
  return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
}
