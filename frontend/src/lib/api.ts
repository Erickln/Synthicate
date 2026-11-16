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

/** Single-room mode: the active party, if any (404 = none yet). */
export const getSession = () => request<{ code: string }>('/api/session')

/**
 * Host: start the party, or take over the running one with a fresh host token.
 * Concurrent calls share one request: each claim rotates the token, so two overlapping claims
 * (e.g. React StrictMode running the effect twice) could otherwise leave this page holding the
 * token the other claim just replaced.
 */
let claimInFlight: Promise<{ code: string; hostToken: string }> | null = null
export function claimHost(): Promise<{ code: string; hostToken: string }> {
  claimInFlight ??= request<{ code: string; hostToken: string }>('/api/session/host', { method: 'POST' }).finally(() => {
    claimInFlight = null
  })
  return claimInFlight
}

export const createRoom = () => request<CreatedRoom>('/api/rooms', { method: 'POST' })

export const getRoom = (code: string) => request<RoomInfo>(`/api/rooms/${encodeURIComponent(code)}`)

export const searchSongs = (q: string, signal?: AbortSignal) =>
  request<Song[]>(`/api/search?q=${encodeURIComponent(q)}`, { signal })

export const isValidRoomCode = (code: string) => /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/.test(code)

export interface LyricLine {
  startMs: number
  text: string
}

/** Timed lyrics (synced: lines) or plain text. source: where they came from. */
export interface Lyrics {
  source: 'ytmusic' | 'lrclib'
  synced: boolean
  lines: LyricLine[]
  text: string
}

/** Lyrics for a song (YouTube Music, else LRCLIB). Rejects with ApiError 404 no_lyrics when none. */
export function getLyrics(song: Song, signal?: AbortSignal): Promise<Lyrics> {
  const q = new URLSearchParams({ videoId: song.videoId, title: song.title, artist: song.artist, duration: String(song.durationSeconds) })
  return request<Lyrics>(`/api/lyrics?${q}`, { signal })
}
