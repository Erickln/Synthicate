import { describe, expect, it } from 'vitest'
import { applyServerMessage, initialRoomData } from './roomStore'
import { item } from '../lib/testData'

describe('applyServerMessage', () => {
  const s0 = initialRoomData
  it('applies joined, queue and now_playing snapshots', () => {
    expect(applyServerMessage(s0, { type: 'joined', payload: { role: 'host', publicId: 'abc', code: 'K7RM' } }).patch).toEqual({
      role: 'host', publicId: 'abc', code: 'K7RM', end: null,
    })
    const q = [item('a')]
    expect(applyServerMessage(s0, { type: 'queue_updated', payload: { queue: q, locked: true, songLimit: 2, acceptVideos: false } }).patch).toEqual({
      queue: q, locked: true, songLimit: 2, acceptVideos: false, autoplayStyle: 'familiar', hostAudioOnly: false, synced: true,
    })
    expect(applyServerMessage(s0, { type: 'queue_updated', payload: { queue: q, locked: false, songLimit: 0, acceptVideos: true, autoplayStyle: 'party', hostAudioOnly: true } }).patch).toMatchObject({
      autoplayStyle: 'party', hostAudioOnly: true,
    })
  })
  it('person_joined (host tab only) becomes a toast, not state', () => {
    const r = applyServerMessage(s0, { type: 'person_joined', payload: { nickname: 'Ana', role: 'guest' } })
    expect(r.patch).toEqual({})
    expect(r.toast).toEqual({ text: 'Ana joined the party', kind: 'info' })
    expect(applyServerMessage(s0, { type: 'person_joined', payload: { role: 'cohost' } }).toast?.text).toBe('A guest joined the party (co-host)')
  })
  it('records whether the first now_playing snapshot had a song, only once', () => {
    const first = applyServerMessage(s0, { type: 'now_playing', payload: { item: item('a'), paused: false, positionMs: 0, serverTime: 1 } }).patch
    expect(first.snapshotHadSong).toBe(true)
    const later = applyServerMessage({ snapshotHadSong: true }, { type: 'now_playing', payload: { item: null, paused: false, positionMs: 0, serverTime: 1 } }).patch
    expect(later).toEqual({ nowPlaying: null, paused: false, positionMs: 0, receivedAt: expect.any(Number) })
    expect(applyServerMessage(s0, { type: 'now_playing', payload: { item: null, paused: false, positionMs: 0, serverTime: 1 } }).patch.snapshotHadSong).toBe(false)
  })
  it('anchors the playback position to the local receive time', () => {
    const p = applyServerMessage(s0, { type: 'now_playing', payload: { item: item('a'), paused: false, positionMs: 42000, serverTime: 1 } }, 5000).patch
    expect(p.positionMs).toBe(42000)
    expect(p.receivedAt).toBe(5000)
  })
  it('tracks roles, the roster and import summaries', () => {
    expect(applyServerMessage(s0, { type: 'role_updated', payload: { role: 'moderator' } }).patch).toEqual({ role: 'moderator' })
    const users = [{ publicId: 'p1', nickname: 'ann', role: 'guest' as const }]
    expect(applyServerMessage(s0, { type: 'roster_updated', payload: { users } }).patch).toEqual({ roster: users })
    const r = applyServerMessage(s0, { type: 'import_done', payload: { title: 'Hits', added: 87, skipped: 12 } })
    expect(r.toast?.text).toBe('Added 87 songs from “Hits” (12 skipped)')
    const f = applyServerMessage(s0, { type: 'error', payload: { code: 'import_failed', message: 'Playlist not found or not public' } })
    expect(f.toast?.text).toMatch(/not public/)
  })
  it('maps room_closed to the end screen and host_status to the banner', () => {
    expect(applyServerMessage(s0, { type: 'room_closed', payload: { reason: 'closed_by_host' } }).patch).toEqual({ end: 'room_closed' })
    expect(applyServerMessage(s0, { type: 'host_status', payload: { connected: false } }).patch).toEqual({ hostConnected: false })
  })
  it('turns errors into localized toasts, but not terminal ones', () => {
    const r = applyServerMessage(s0, { type: 'error', payload: { code: 'cap_reached', message: 'x', requestId: 'r1' } })
    expect(r.patch.lastError).toEqual({ code: 'cap_reached', requestId: 'r1' })
    expect(r.toast?.text).toMatch(/song limit/)
    expect(applyServerMessage(s0, { type: 'error', payload: { code: 'banned', message: 'x' } }).toast).toBeUndefined()
    expect(applyServerMessage(s0, { type: 'error', payload: { code: 'song_unplayable', message: 'x' } }).toast?.kind).toBe('info')
  })
})

describe('history_updated', () => {
  it('replaces the Played list', () => {
    const items = [{ id: 'p1', song: { videoId: 'aaaaaaaaaaa', title: 'A', artist: 'X', thumbnail: '', durationSeconds: 100 }, addedBy: null, isAutoplay: true, byHost: false, imported: false, playedAt: '2026-01-01T00:00:00Z' }]
    expect(applyServerMessage({ snapshotHadSong: null }, { type: 'history_updated', payload: { items } }).patch).toEqual({ history: items })
  })
})
