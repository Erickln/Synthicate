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
