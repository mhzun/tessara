/**
 * 部署端点。默认全部同源（Docker 镜像或反代后面，页面与后端在同一个源上）。
 * 前后端分开部署时，在构建时用 VITE_API_BASE / VITE_RELAY_BASE 指定；
 * 运行起来之后，后端 /v1/config 下发的地址（环境变量 MESH_CF_RELAY）优先。
 *
 * 安卓壳里没有「同源」这回事：页面必须先知道服务器地址。地址存在本机（`tessara.server`），
 * 启动时由 actions.initApp 应用到接口层与端点表。
 */
const BUILD_API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? ''
export const RELAY_BASE: string = (import.meta.env.VITE_RELAY_BASE as string | undefined) ?? ''

let runtimeApiBase = BUILD_API_BASE

/** 当前的后端基地址；空串表示与页面同源。 */
export function apiBase(): string {
  return runtimeApiBase
}

/** 运行时切换后端地址（设置里的「服务器地址」）。 */
export function setApiBase(url: string): void {
  runtimeApiBase = url.trim().replace(/\/+$/, '')
}

/** 构建时写死的默认后端地址（设置页的占位提示用）。 */
export const DEFAULT_API_BASE = BUILD_API_BASE

export const APP_VERSION: string = __APP_VERSION__

/** 房间码与好友码共用的字符集（去掉容易看错的 0/1/I/O）。 */
export const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 一个房间在协议层最多两个端（各中继与自建后端都按 2 端拒绝第三端）。 */
export const MAX_PEERS = 2
