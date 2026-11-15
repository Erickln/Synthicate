// REST client for the Go backend (same origin; Vite proxies /api in dev, Nginx in prod).
import type { Song } from '../types/ws'

export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, init)
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError(0, 'network', 'network error')
  }
  const body: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const e = (body as { error?: { code?: string; message?: string } } | null)?.error
    throw new ApiError(res.status, e?.code ?? 'internal_error', e?.message ?? res.statusText)
  }
  return body as T
}

export interface CreatedRoom {
  code: string
  hostToken: string
  expiresAt: string
}

export interface RoomInfo {
  code: string
  locked: boolean
  createdAt: string
  expiresAt: string
}

export interface AppConfig {
  /** Public base URL for join links/QR (the party's quick-tunnel URL); empty when not set. */
  publicUrl: string
  /** False for visitors who came through the party tunnel: only the host PC starts parties. */
  canCreateRoom?: boolean
}

export const getConfig = () => request<AppConfig>('/api/config')

export const createRoom = () => request<CreatedRoom>('/api/rooms', { method: 'POST' })

export const getRoom = (code: string) => request<RoomInfo>(`/api/rooms/${encodeURIComponent(code)}`)

export const searchSongs = (q: string, signal?: AbortSignal) =>
  request<Song[]>(`/api/search?q=${encodeURIComponent(q)}`, { signal })

export const isValidRoomCode = (code: string) => /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/.test(code)
