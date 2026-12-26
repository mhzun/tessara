/**
 * 本地持久化：小数据走 localStorage（带 `tessara.` 前缀），大块二进制（自定义背景）走 IndexedDB。
 * 写入前一律 JSON 往返，避免把响应式代理送进结构化克隆。
 */

const PREFIX = 'tessara.'
const DB_NAME = 'tessara-local'
const STORE = 'blobs'

export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    // 无痕模式或配额已满：设置只是不落盘
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('indexeddb open failed'))
  })
}

function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode)
        const request = run(tx.objectStore(STORE))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('indexeddb request failed'))
        tx.oncomplete = () => db.close()
      }),
  )
}

export async function blobGet(key: string): Promise<Blob | null> {
  try {
    return (await withStore<Blob | undefined>('readonly', (store) => store.get(key))) ?? null
  } catch {
    return null
  }
}

export async function blobSet(key: string, blob: Blob): Promise<void> {
  await withStore('readwrite', (store) => store.put(blob, key))
}

export async function blobDelete(key: string): Promise<void> {
  try {
    await withStore('readwrite', (store) => store.delete(key))
  } catch {
    // 没有这个键
  }
}
