import { create } from 'zustand'
import { t } from '../i18n/en'
import type { ConnStatus } from '../lib/socket'
import type { AutoplayStyle, EndReason, ErrorCode, PlayedItem, QueueItem, Role, RosterUser, ServerMessage } from '../types/ws'

export interface Toast {
  id: number
  text: string
  kind: 'error' | 'info'
}

export interface RoomData {
  code: string | null
  role: Role | null
  publicId: string | null
  status: ConnStatus
  queue: QueueItem[]
  locked: boolean
  /** Max waiting songs per guest; 0 = unlimited. */
  songLimit: number
  acceptVideos: boolean
  autoplayStyle: AutoplayStyle
  /** Host Audio Mode: music plays only on the host's device (guests get a jukebox remote). */
  hostAudioOnly: boolean
  /** People connected right now (one entry per person). */
  roster: RosterUser[]
  nowPlaying: QueueItem | null
  /** Songs that already played, oldest first. */
  history: PlayedItem[]
  paused: boolean
  /** Playback timeline of nowPlaying: position at `receivedAt` (local clock, ms). */
  positionMs: number
  receivedAt: number
  hostConnected: boolean
  end: EndReason | null
  /** True once the first snapshot arrived (avoid flashing "empty queue" while connecting). */
  synced: boolean
  /** Whether a song was already playing in the first snapshot after this page connected
   *  (null until it arrives). Used to detect "refreshed mid-song". */
  snapshotHadSong: boolean | null
  /** Last error code from the server, with its requestId, for actions waiting on a result. */
  lastError: { code: ErrorCode; requestId?: string } | null
  /** Host tab only: like state of the current song on the connected YouTube Music account. */
  like: { videoId: string; liked: boolean; disliked?: boolean; available: boolean; expired?: boolean } | null
}

export const initialRoomData: RoomData = {
  code: null,
  role: null,
  publicId: null,
  status: 'connecting',
  queue: [],
  locked: false,
  songLimit: 0,
  acceptVideos: true,
  autoplayStyle: 'familiar',
  hostAudioOnly: false,
  roster: [],
  nowPlaying: null,
  history: [],
  paused: false,
  positionMs: 0,
  receivedAt: 0,
  hostConnected: false,
  end: null,
  synced: false,
  snapshotHadSong: null,
  lastError: null,
  like: null,
}

export const errorText = (code: string): string => (t.errors as Record<string, string>)[code] ?? t.errors.internal_error

/** Pure reducer: how a server message changes room data (plus an optional toast). */
export function applyServerMessage(state: Pick<RoomData, 'snapshotHadSong'>, msg: ServerMessage, now: number = Date.now()): { patch: Partial<RoomData>; toast?: Omit<Toast, 'id'> } {
  switch (msg.type) {
    case 'joined':
      return { patch: { role: msg.payload.role, publicId: msg.payload.publicId, code: msg.payload.code, end: null } }
    case 'queue_updated':
      return {
        patch: {
          queue: msg.payload.queue,
          locked: msg.payload.locked,
          songLimit: msg.payload.songLimit ?? 0,
          acceptVideos: msg.payload.acceptVideos ?? true,
          autoplayStyle: msg.payload.autoplayStyle ?? 'familiar',
          hostAudioOnly: msg.payload.hostAudioOnly ?? false,
          synced: true,
        },
      }
    case 'roster_updated':
      return { patch: { roster: msg.payload.users } }
    case 'role_updated':
      return { patch: { role: msg.payload.role } }
    case 'like_status':
      return { patch: { like: msg.payload } }
    case 'person_joined':
      return { patch: {}, toast: { text: t.join.joined(msg.payload.nickname, msg.payload.role), kind: 'info' } }
    case 'import_done':
      return { patch: {}, toast: { text: t.host.importDone(msg.payload.title, msg.payload.added, msg.payload.skipped), kind: 'info' } }
    case 'now_playing':
      return {
        patch: {
          nowPlaying: msg.payload.item,
          paused: msg.payload.paused,
          positionMs: msg.payload.positionMs ?? 0,
          receivedAt: now,
          ...(state.snapshotHadSong === null ? { snapshotHadSong: msg.payload.item !== null } : {}),
        },
      }
    case 'history_updated':
      return { patch: { history: msg.payload.items ?? [] } }
    case 'host_status':
      return { patch: { hostConnected: msg.payload.connected } }
    case 'room_closed':
      return { patch: { end: 'room_closed' } }
    case 'error': {
      const { code, requestId } = msg.payload
      // Terminal errors are followed by a close; the end screen explains them, so no toast.
      const terminal = code === 'banned' || code === 'host_replaced' || code === 'invalid_host_token' || code === 'room_full'
      // A few errors carry a useful server message (e.g. why a playlist can't be imported).
      const text = code === 'import_failed' && msg.payload.message ? `${errorText(code)} ${msg.payload.message}` : errorText(code)
      return {
        patch: { lastError: { code, requestId } },
        toast: terminal ? undefined : { text, kind: code === 'song_unplayable' || code === 'song_voted_off' ? 'info' : 'error' },
      }
    }
    default:
      return { patch: {} }
  }
}

interface RoomStore extends RoomData {
  toasts: Toast[]
  handleMessage(msg: ServerMessage): void
  setStatus(status: ConnStatus): void
  setEnd(reason: EndReason): void
  pushToast(text: string, kind?: Toast['kind']): void
  dismissToast(id: number): void
  reset(): void
}

let toastSeq = 0

export const useRoomStore = create<RoomStore>()((set, get) => ({
  ...initialRoomData,
  toasts: [],
  handleMessage(msg) {
    const { patch, toast } = applyServerMessage(get(), msg)
    set(patch)
    if (toast) get().pushToast(toast.text, toast.kind)
  },
  setStatus(status) {
    set({ status })
  },
  setEnd(reason) {
    // Keep the first, most specific reason (room_closed arrives before its 4004 close).
    if (!get().end) set({ end: reason })
  },
  pushToast(text, kind = 'error') {
    const id = ++toastSeq
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind }] }))
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }))
  },
  reset() {
    set({ ...initialRoomData, toasts: [] })
  },
}))
