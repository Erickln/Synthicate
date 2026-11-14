// Typed, reconnecting WebSocket client for one room.
//
// - Before (re)connecting it may check GET /api/rooms/{code}: a failed WS handshake only shows up
//   as a generic 1006 close, so a 404 there is how we learn the room is gone.
// - Close codes 4xxx are terminal (banned, room closed, ...): no retry.
// - Anything else reconnects with exponential backoff + jitter, then re-joins (fresh snapshot).
// - Messages are never queued while offline; send() returns null and the UI shows "Reconnecting…".
import { ApiError, getRoom } from './api'
import {
  endReasonForClose,
  isTerminalClose,
  type ClientMessageType,
  type ClientPayloads,
  type EndReason,
  type ServerMessage,
} from '../types/ws'

export type ConnStatus = 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface SocketHandlers {
  onMessage(msg: ServerMessage): void
  onStatus(status: ConnStatus): void
  onEnd(reason: EndReason): void
}

/** Backoff: 0.5s, 1s, 2s, ... capped at 10s, with 50–100% jitter. */
export function reconnectDelay(attempt: number, rand: () => number = Math.random): number {
  const base = Math.min(10_000, 500 * 2 ** attempt)
  return Math.round(base / 2 + (rand() * base) / 2)
}

/** Every Nth failed attempt, ask the REST API whether the room still exists. */
export const ROOM_RECHECK_EVERY = 5

export function wsUrl(code: string, loc: Pick<Location, 'protocol' | 'host'> = window.location): string {
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${loc.host}/ws?room=${encodeURIComponent(code)}`
}

export interface SocketDeps {
  WebSocket: typeof WebSocket
  checkRoom: (code: string) => Promise<unknown>
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (id: unknown) => void
  url: (code: string) => string
}

const defaultDeps = (): SocketDeps => ({
  WebSocket: globalThis.WebSocket,
  checkRoom: getRoom,
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  url: (code) => wsUrl(code),
})

export class RoomSocket {
  private ws: WebSocket | null = null
  private attempt = 0
  private joined = false
  private stopped = false
  private timer: unknown = null
  private seq = 0
  private readonly code: string
  private readonly join: ClientPayloads['join_room']
  private readonly h: SocketHandlers
  private readonly deps: SocketDeps

  constructor(code: string, join: ClientPayloads['join_room'], handlers: SocketHandlers, deps?: Partial<SocketDeps>) {
    this.code = code
    this.join = join
    this.h = handlers
    this.deps = { ...defaultDeps(), ...deps }
  }

  /** Validates the room, then connects. */
  async start(): Promise<void> {
    this.h.onStatus('connecting')
    if (!(await this.roomExists())) return
    this.open()
  }

  stop(): void {
    this.stopped = true
    if (this.timer !== null) this.deps.clearTimeout(this.timer)
    this.timer = null
    const ws = this.ws
    this.ws = null
    if (ws && ws.readyState <= 1) ws.close(1000, 'bye')
  }

  get isJoined(): boolean {
    return this.joined
  }

  /** Sends a message if joined; returns its requestId, or null if offline. */
  send<K extends ClientMessageType>(type: K, payload: ClientPayloads[K]): string | null {
    const ws = this.ws
    if (!ws || !this.joined || ws.readyState !== this.deps.WebSocket.OPEN) return null
    const requestId = `r${++this.seq}`
    ws.send(JSON.stringify({ type, payload, requestId }))
    return requestId
  }

  /** Returns false (and ends the socket) if the REST API says the room is gone. */
  private async roomExists(): Promise<boolean> {
    try {
      await this.deps.checkRoom(this.code)
      return !this.stopped
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 400)) {
        this.end('room_not_found')
        return false
      }
      // Network or server error: keep trying; the WS attempt will fail and back off.
      return !this.stopped
    }
  }

  private open(): void {
    if (this.stopped) return
    const ws = new this.deps.WebSocket(this.deps.url(this.code))
    this.ws = ws
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'join_room', payload: this.join }))
    }
    ws.onmessage = (ev: MessageEvent) => {
      let msg: ServerMessage
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage
      } catch {
        return
      }
      if (msg.type === 'joined') {
        this.joined = true
        this.attempt = 0
        this.h.onStatus('open')
      }
      this.h.onMessage(msg)
    }
    ws.onclose = (ev: CloseEvent) => {
      if (this.ws !== ws) return // superseded or stopped
      this.ws = null
      this.joined = false
      if (this.stopped) return
      if (isTerminalClose(ev.code)) {
        this.end(endReasonForClose(ev.code))
        return
      }
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect(): void {
    this.h.onStatus('reconnecting')
    const delay = reconnectDelay(this.attempt)
    this.attempt++
    const recheck = this.attempt % ROOM_RECHECK_EVERY === 0
    this.timer = this.deps.setTimeout(async () => {
      this.timer = null
      if (recheck && !(await this.roomExists())) return
      this.open()
    }, delay)
  }

  private end(reason: EndReason): void {
    this.stopped = true
    this.h.onStatus('closed')
    this.h.onEnd(reason)
  }
}
