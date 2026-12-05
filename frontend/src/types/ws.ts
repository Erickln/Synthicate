// TypeScript mirror of the WebSocket contract (source of truth: backend/internal/hub/protocol.go,
// documented in CLAUDE.md). Keep both in sync.

export interface Song {
  videoId: string
  title: string
  artist: string
  thumbnail: string
  durationSeconds: number
  /** "song" = YouTube Music audio track, "video" = official music video. */
  kind?: 'song' | 'video'
  /** First artist's YouTube Music channel ID (for links), when known. */
  artistId?: string
}

export interface PublicGuest {
  publicId: string
  nickname?: string
}

export interface QueueItem {
  id: string
  song: Song
  addedBy: PublicGuest | null // null = autoplay
  votes: number
  votedByMe: boolean
  addedByMe: boolean
  isAutoplay: boolean
  addedAt: string
  byHost: boolean // "Host pick"
  pinned: boolean // "Pinned by host": holds its slot regardless of votes
  imported: boolean // from a playlist import ("Playlist"): starts at 0 votes
  /** Vote-off (Phase 20): remove votes so far and how many it needs with the people present now. */
  removeVotes: number
  removeNeeded: number
  removeVotedByMe: boolean
  /** This viewer added it and nobody else voted for it: they may remove it. */
  canRemove: boolean
  /** This viewer may vote it off (not their own song, not a host pick, not pinned). */
  canVoteOff: boolean
}

/** A song that already played in this party (the "Played" list). */
export interface PlayedItem {
  id: string
  song: Song
  addedBy: PublicGuest | null // null = autoplay
  isAutoplay: boolean
  byHost: boolean
  imported: boolean
  playedAt: string
}

// ---- Client -> server ----

export interface ClientPayloads {
  join_room: { guestId: string; nickname?: string; hostToken?: string }
  add_song: { song: Song }
  toggle_vote: { itemId: string }
  song_error: { itemId: string; errorCode: number }
  host_pop_next: { currentItemId: string }
  host_skip: { currentItemId: string }
  host_remove_song: { itemId: string }
  host_pause: Record<string, never>
  host_resume: Record<string, never>
  host_ban_guest: { publicId: string }
  host_lock_queue: { locked: boolean }
  host_close_room: Record<string, never>
  host_move_song: { itemId: string; toIndex: number }
  host_unpin_song: { itemId: string }
  host_set_song_limit: { limit: number }
  host_playback: { itemId: string; state: 'playing' | 'paused'; positionMs: number }
  host_restart_song: { currentItemId: string }
  host_clear_queue: Record<string, never>
  host_set_moderator: { publicId: string; moderator: boolean }
  host_set_accept_videos: { accept: boolean }
  host_import_playlist: { url: string }
  host_like_song: { videoId: string; like: boolean }
  host_play_now: { itemId: string }
  host_play_song: { videoId: string }
  host_rate_song: { videoId: string; rating: Rating }
  host_set_autoplay_style: { style: AutoplayStyle }
  host_set_host_audio: { on: boolean }
  remove_own_song: { itemId: string }
  toggle_remove_vote: { itemId: string }
}

/** The host's rating of a song on their YouTube Music account. */
export type Rating = 'like' | 'dislike' | 'none'

/** How autoplay picks songs (host setting). Familiar, Discover and Deep Cuts need the host's account. */
export const AUTOPLAY_STYLES = ['familiar', 'discover', 'deepcuts', 'party', 'chill'] as const
export type AutoplayStyle = (typeof AUTOPLAY_STYLES)[number]
export const styleNeedsAccount = (s: AutoplayStyle): boolean => s !== 'party' && s !== 'chill'

/** Host "songs per person" choices; 0 = unlimited (the default). */
export const SONG_LIMITS = [0, 1, 2, 3, 5, 10] as const

export type ClientMessageType = keyof ClientPayloads

// ---- Server -> client ----

export type Role = 'host' | 'cohost' | 'moderator' | 'guest'

export interface RosterUser {
  publicId: string
  nickname?: string
  role: Role
}
export type RoomClosedReason = 'closed_by_host' | 'expired'

export interface ServerPayloads {
  joined: { role: Role; publicId: string; code: string }
  queue_updated: { queue: QueueItem[]; locked: boolean; songLimit: number; acceptVideos: boolean; autoplayStyle?: AutoplayStyle; hostAudioOnly?: boolean }
  roster_updated: { users: RosterUser[] }
  role_updated: { role: Role }
  import_done: { title: string; added: number; skipped: number }
  /** To the /host tab only: available=false means no YouTube Music account is connected. */
  like_status: { videoId: string; liked: boolean; disliked?: boolean; available: boolean; expired?: boolean }
  /** To the host's /host tab only: someone new entered the party. */
  person_joined: { nickname?: string; role: Role }
  /** positionMs = playback position at serverTime (unix ms). */
  now_playing: { item: QueueItem | null; paused: boolean; positionMs: number; serverTime: number }
  /** The Played list, oldest first (on join and when a song ends). */
  history_updated: { items: PlayedItem[] }
  host_status: { connected: boolean }
  room_closed: { reason: RoomClosedReason }
  error: { code: ErrorCode; message: string; requestId?: string }
}

export type ServerMessage = {
  [K in keyof ServerPayloads]: { type: K; payload: ServerPayloads[K] }
}[keyof ServerPayloads]

export type ErrorCode =
  | 'invalid_message'
  | 'not_joined'
  | 'already_joined'
  | 'invalid_host_token'
  | 'host_replaced'
  | 'banned'
  | 'room_full'
  | 'room_not_found'
  | 'rate_limited'
  | 'internal_error'
  | 'not_host'
  | 'not_allowed'
  | 'videos_disabled'
  | 'invalid_playlist'
  | 'import_failed'
  | 'like_failed'
  | 'queue_locked'
  | 'cap_reached'
  | 'already_playing'
  | 'already_voted'
  | 'item_not_found'
  | 'invalid_song'
  | 'song_unplayable'
  | 'cannot_remove'
  | 'voted_off'
  | 'song_voted_off'

// Close codes >= 4000 are terminal: never auto-reconnect.
export const CloseCode = {
  Banned: 4001,
  HostReplaced: 4002,
  InvalidHostToken: 4003,
  RoomClosed: 4004,
  RoomFull: 4005,
  RoomNotFound: 4006,
  ProtocolError: 4007,
} as const

export function isTerminalClose(code: number): boolean {
  return code >= 4000 && code < 5000
}

/** Why a connection ended for good (shown as an end screen). */
export type EndReason =
  | 'banned'
  | 'host_replaced'
  | 'invalid_host_token'
  | 'room_closed'
  | 'room_full'
  | 'room_not_found'
  | 'protocol_error'
  | 'not_host'

export function endReasonForClose(code: number): EndReason {
  switch (code) {
    case CloseCode.Banned:
      return 'banned'
    case CloseCode.HostReplaced:
      return 'host_replaced'
    case CloseCode.InvalidHostToken:
      return 'invalid_host_token'
    case CloseCode.RoomClosed:
      return 'room_closed'
    case CloseCode.RoomFull:
      return 'room_full'
    case CloseCode.RoomNotFound:
      return 'room_not_found'
    default:
      return 'protocol_error'
  }
}
