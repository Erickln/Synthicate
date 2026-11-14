// All user-facing strings live here so another language can be added later.
import type { EndReason, ErrorCode } from '../types/ws'

export const en = {
  appName: 'DemocraJam',
  tagline: 'The crowd decides the beat, one vote at a time.',

  landing: {
    startParty: 'Start a party',
    starting: 'Creating room…',
    startHint: 'Open this on the computer that plays the music (and streams it).',
    joinTitle: 'Join a party',
    joinPlaceholder: 'Room code',
    joinButton: 'Join',
    invalidCode: 'Room codes are 4 characters.',
    resumeHosting: (code: string) => `Back to your party ${code}`,
  },

  host: {
    joinTitle: 'Join the party',
    scanHint: 'Scan or open',
    upNext: 'Up next',
    emptyQueue: 'The queue is empty. Scan the code and add a song!',
    nothingPlaying: 'Nothing playing yet',
    requestedBy: (name: string) => `requested by ${name}`,
    anonymous: 'a guest',
    autoplay: 'Autoplay',
    votes: (n: number) => (n === 1 ? '1 vote' : `${n} votes`),
    paused: 'Paused',
    locked: 'Queue locked',
    moreInQueue: (n: number) => `+${n} more`,
    startTitle: 'Ready to party?',
    startButton: 'Start party',
    startHint: 'Click once so the browser allows sound. Then share this tab on Discord.',
    resumeTitle: 'Playback paused by the browser',
    resumeButton: 'Tap to resume',
    controls: {
      skip: 'Skip',
      pause: 'Pause',
      resume: 'Resume',
      lock: 'Lock queue',
      unlock: 'Unlock queue',
      endParty: 'End party',
      hide: 'Hide controls',
      remove: 'Remove',
      ban: 'Ban',
      shortcuts: 'S skip · P pause · L lock · H hide controls',
    },
    confirmEndTitle: 'End the party?',
    confirmEndBody: 'Everyone is disconnected and the room is deleted.',
    confirmBanTitle: (name: string) => `Ban ${name}?`,
    confirmBanBody: 'Their queued songs and votes are removed and they can’t rejoin this room.',
    confirm: 'Confirm',
    cancel: 'Cancel',
  },

  join: {
    comingSoon: 'The guest view arrives in the next update.',
    roomCode: (code: string) => `Room ${code}`,
  },

  connection: {
    connecting: 'Connecting…',
    open: 'Live',
    reconnecting: 'Reconnecting…',
    closed: 'Disconnected',
  },

  end: {
    title: {
      banned: 'You were removed from this party',
      host_replaced: 'This party is open in another tab',
      invalid_host_token: 'You’re not the host of this room',
      room_closed: 'The party has ended',
      room_full: 'This party is full',
      room_not_found: 'Room not found',
      protocol_error: 'Something went wrong',
      not_host: 'You’re not the host of this room',
    } satisfies Record<EndReason, string>,
    hint: {
      banned: 'Ask the host if you think this is a mistake.',
      host_replaced: 'Only one tab can play the music. Close this one.',
      invalid_host_token: 'Open the room from the browser that created it.',
      room_closed: 'Thanks for listening!',
      room_full: 'Try again later.',
      room_not_found: 'Check the code, or the party may have expired.',
      protocol_error: 'Reload the page to try again.',
      not_host: 'Open the room from the browser that created it.',
    } satisfies Record<EndReason, string>,
    home: 'Back to start',
  },

  crash: {
    reload: 'Reload',
  },

  errors: {
    invalid_message: 'That didn’t work. Please try again.',
    not_joined: 'Not connected to the room yet.',
    already_joined: 'Already connected.',
    invalid_host_token: 'You’re not the host of this room.',
    host_replaced: 'This party was opened in another tab.',
    banned: 'You were removed from this party.',
    room_full: 'This party is full.',
    room_not_found: 'Room not found.',
    rate_limited: 'Slow down a little!',
    internal_error: 'Something went wrong on our side.',
    not_host: 'Only the host can do that.',
    queue_locked: 'The host locked the queue.',
    cap_reached: 'You already have 3 songs waiting. Wait until one plays.',
    already_playing: 'That song is playing right now.',
    already_voted: 'You already voted for that song.',
    item_not_found: 'That song is no longer in the queue.',
    invalid_song: 'That song can’t be added.',
    song_unplayable: 'A song couldn’t be played here and was skipped.',
    network: 'Can’t reach the server.',
  } satisfies Record<ErrorCode | 'network', string>,
}

export type Strings = typeof en
export const t = en
