// Shared YouTube iFrame player plumbing for the Host player and guests' listen-along players.

/** The subset of the raw YT.Player API we use (react-youtube's event.target). */
export interface RawPlayer {
  loadVideoById(videoId: string, startSeconds?: number): void
  cueVideoById(videoId: string, startSeconds?: number): void
  playVideo(): void
  pauseVideo(): void
  stopVideo(): void
  mute(): void
  unMute(): void
  isMuted(): unknown
  setVolume?(volume: number): void
  getVolume?(): unknown
  getCurrentTime?(): unknown
  getIframe?(): HTMLIFrameElement | null
  getDuration?(): number
  seekTo?(seconds: number, allowSeekAhead: boolean): void
}

/**
 * Wraps the raw player so a YouTube API exception (e.g. calling into a player whose iframe was
 * already destroyed) can never crash React: the stream must never go blank.
 */
export interface SafePlayer {
  raw: RawPlayer
  load(videoId: string, startSeconds?: number): void
  cue(videoId: string, startSeconds?: number): void
  play(): void
  pause(): void
  stop(): void
  seek(seconds: number): void
  mute(): void
  unMute(): void
  setVolume(level: number): void
  isMuted(): boolean
  currentTime(): number
}

export function iframeAlive(raw: RawPlayer): boolean {
  try {
    const f = raw.getIframe?.()
    return !f || f.isConnected
  } catch {
    return false
  }
}

export function makeSafe(raw: RawPlayer): SafePlayer {
  const call = (what: string, fn: () => void) => {
    try {
      if (iframeAlive(raw)) fn()
    } catch (err) {
      console.warn(`player.${what} failed`, err)
    }
  }
  return {
    raw,
    load: (id, start = 0) => call('load', () => raw.loadVideoById(id, Math.max(0, start))),
    cue: (id, start = 0) => call('cue', () => raw.cueVideoById(id, Math.max(0, start))),
    play: () => call('play', () => raw.playVideo()),
    pause: () => call('pause', () => raw.pauseVideo()),
    stop: () => call('stop', () => raw.stopVideo()),
    seek: (s) => call('seek', () => raw.seekTo?.(Math.max(0, s), true)),
    mute: () => call('mute', () => raw.mute()),
    unMute: () => call('unMute', () => raw.unMute()),
    setVolume: (v) => call('setVolume', () => raw.setVolume?.(v)),
    isMuted: () => {
      try {
        return raw.isMuted() === true
      } catch {
        return false
      }
    },
    currentTime: () => {
      try {
        const v = Number(raw.getCurrentTime?.())
        return Number.isFinite(v) ? v : 0
      } catch {
        return 0
      }
    },
  }
}

// Stable object: react-youtube recreates the player when opts change.
// host: www.youtube.com (never youtube-nocookie) so the viewer's Premium session applies.
export const PLAYER_OPTS = {
  host: 'https://www.youtube.com',
  width: '100%',
  height: '100%',
  playerVars: {
    autoplay: 0 as const,
    playsinline: 1 as const,
    rel: 0 as const,
    origin: typeof window === 'undefined' ? undefined : window.location.origin,
  },
}
