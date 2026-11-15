export function displayName(nickname: string | undefined, fallback: string): string {
  return nickname && nickname.trim() ? nickname : fallback
}

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/**
 * Public base URL for join links/QR, in priority order:
 * 1. runtime config from the backend (party mode: the quick-tunnel URL, new every run)
 * 2. build-time VITE_PUBLIC_URL
 * 3. this page's origin
 */
export function resolvePublicBase(runtime: string | null | undefined, buildTime: string | undefined, origin: string): string {
  const base = runtime?.trim() || buildTime?.trim() || origin
  return base.replace(/\/+$/, '')
}

export const joinUrl = (base: string, code: string): string => `${base}/join/${code}`

/**
 * A larger version of a song's art for the hero and the blurred backdrop. YouTube Music art
 * (googleusercontent) takes a size suffix; video stills on i.ytimg have fixed sizes, of which
 * hqdefault always exists.
 */
export function largeArt(url: string | undefined, size = 544): string {
  if (!url) return ''
  if (/googleusercontent\.com|ggpht\.com/.test(url)) return url.replace(/=w\d+-h\d+/, `=w${size}-h${size}`)
  return url.replace(/\/(default|mqdefault)\.(jpg|webp)(\?.*)?$/, '/hqdefault.$2')
}

/** Vote button state for a queue item: whoever imported a song can't vote for it. */
export function voteState(item: { votedByMe: boolean; canVote?: boolean }): 'locked' | 'voted' | 'open' {
  if (item.canVote === false) return 'locked'
  return item.votedByMe ? 'voted' : 'open'
}
