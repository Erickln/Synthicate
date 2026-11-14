export function displayName(nickname: string | undefined, fallback: string): string {
  return nickname && nickname.trim() ? nickname : fallback
}

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** Public base URL for join links/QR: VITE_PUBLIC_URL (e.g. the tunnel) or this page's origin. */
export function joinUrl(code: string): string {
  const base = (import.meta.env.VITE_PUBLIC_URL as string | undefined)?.trim() || window.location.origin
  return `${base.replace(/\/+$/, '')}/join/${code}`
}
