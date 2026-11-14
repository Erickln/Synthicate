import { describe, expect, it } from 'vitest'
import { ApiError } from './api'
import { reconnectDelay, RoomSocket, ROOM_RECHECK_EVERY, wsUrl, type ConnStatus } from './socket'
import type { EndReason, ServerMessage } from '../types/ws'

class FakeWS {
  static OPEN = 1
  static instances: FakeWS[] = []
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: ((ev: { code: number }) => void) | null = null
  url: string
  constructor(url: string) {
    this.url = url
    FakeWS.instances.push(this)
  }
  send(data: string) { this.sent.push(data) }
  close() { this.readyState = 3 }
  // test helpers
  open() { this.readyState = 1; this.onopen?.() }
  receive(msg: ServerMessage) { this.onmessage?.({ data: JSON.stringify(msg) }) }
  drop(code: number) { this.readyState = 3; this.onclose?.({ code }) }
}

function setup(checkRoom: () => Promise<unknown> = async () => ({})) {
  FakeWS.instances = []
  const timers: Array<() => void> = []
  const statuses: ConnStatus[] = []
  const ends: EndReason[] = []
  const msgs: ServerMessage[] = []
  const sock = new RoomSocket(
    'K7RM',
    { guestId: 'guest-1234', hostToken: 'tok' },
    { onMessage: (m) => msgs.push(m), onStatus: (s) => statuses.push(s), onEnd: (r) => ends.push(r) },
    {
      WebSocket: FakeWS as unknown as typeof WebSocket,
      checkRoom,
      setTimeout: (fn) => { timers.push(fn); return timers.length },
      clearTimeout: () => {},
      url: (c) => `ws://test/ws?room=${c}`,
    },
  )
  const flush = async () => { await Promise.resolve(); await Promise.resolve() }
  const fireTimer = async () => { const fn = timers.shift(); fn?.(); await flush() }
  return { sock, timers, statuses, ends, msgs, flush, fireTimer, last: () => FakeWS.instances.at(-1)! }
}

const joined: ServerMessage = { type: 'joined', payload: { role: 'host', publicId: 'p', code: 'K7RM' } }

describe('RoomSocket', () => {
  it('joins on open and only sends once joined', async () => {
    const t = setup()
    await t.sock.start()
    const ws = t.last()
    ws.open()
    expect(JSON.parse(ws.sent[0])).toEqual({ type: 'join_room', payload: { guestId: 'guest-1234', hostToken: 'tok' } })
    expect(t.sock.send('host_pause', {})).toBeNull() // not joined yet
    ws.receive(joined)
    expect(t.statuses.at(-1)).toBe('open')
    const id = t.sock.send('host_lock_queue', { locked: true })
    expect(id).toMatch(/^r\d+$/)
    expect(JSON.parse(ws.sent[1])).toEqual({ type: 'host_lock_queue', payload: { locked: true }, requestId: id })
  })

  it('does not reconnect after a terminal 4xxx close', async () => {
    const t = setup()
    await t.sock.start()
    t.last().open()
    t.last().receive(joined)
    t.last().drop(4001)
    expect(t.ends).toEqual(['banned'])
    expect(t.statuses.at(-1)).toBe('closed')
    expect(t.timers).toHaveLength(0)
  })

  it('reconnects after a network drop and re-joins', async () => {
    const t = setup()
    await t.sock.start()
    t.last().open()
    t.last().receive(joined)
    t.last().drop(1006)
    expect(t.statuses.at(-1)).toBe('reconnecting')
    expect(t.timers).toHaveLength(1)
    await t.fireTimer()
    expect(FakeWS.instances).toHaveLength(2)
    t.last().open()
    expect(JSON.parse(t.last().sent[0]).type).toBe('join_room')
  })

  it('ends with room_not_found when the REST check says 404', async () => {
    const t = setup(async () => { throw new ApiError(404, 'room_not_found', 'gone') })
    await t.sock.start()
    expect(t.ends).toEqual(['room_not_found'])
    expect(FakeWS.instances).toHaveLength(0)
  })

  it(`re-checks the room every ${ROOM_RECHECK_EVERY} failed attempts`, async () => {
    let calls = 0
    let gone = false
    const t = setup(async () => { calls++; if (gone) throw new ApiError(404, 'room_not_found', 'gone') })
    await t.sock.start()
    expect(calls).toBe(1)
    for (let i = 0; i < ROOM_RECHECK_EVERY - 1; i++) {
      t.last().drop(1006)
      await t.fireTimer()
    }
    expect(calls).toBe(1)
    gone = true
    t.last().drop(1006)
    await t.fireTimer()
    expect(calls).toBe(2)
    expect(t.ends).toEqual(['room_not_found'])
  })

  it('stop() prevents reconnects', async () => {
    const t = setup()
    await t.sock.start()
    t.sock.stop()
    t.last().drop(1006)
    expect(t.timers).toHaveLength(0)
  })
})

describe('helpers', () => {
  it('backs off exponentially with jitter, capped at 10s', () => {
    expect(reconnectDelay(0, () => 0)).toBe(250)
    expect(reconnectDelay(0, () => 1)).toBe(500)
    expect(reconnectDelay(3, () => 1)).toBe(4000)
    expect(reconnectDelay(20, () => 1)).toBe(10000)
  })
  it('builds ws/wss URLs from the page location', () => {
    expect(wsUrl('K7RM', { protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws?room=K7RM')
    expect(wsUrl('K7RM', { protocol: 'https:', host: 'jam.example.com' })).toBe('wss://jam.example.com/ws?room=K7RM')
  })
})
