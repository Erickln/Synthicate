// Lyrics timing helpers (pure, unit-tested).
import type { LyricLine } from './api'

/** Index of the line being sung at positionMs (the last line that started), or -1 before the first. */
export function currentLineIndex(lines: LyricLine[], positionMs: number): number {
  let lo = 0
  let hi = lines.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].startMs <= positionMs) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

/** The party's playback position now, from the shared timeline (same on every screen). */
export function timelinePosition(t: { positionMs: number; receivedAt: number; paused: boolean }, now: number = Date.now()): number {
  return t.paused ? t.positionMs : t.positionMs + Math.max(0, now - t.receivedAt)
}

/** True when the host box text is a link/ID to import rather than words to search for. */
export function looksLikeImport(text: string): boolean {
  const s = text.trim()
  if (/^https?:\/\//i.test(s)) return /(^|\.)youtu(\.be|be\.com)/i.test(new URL(s, 'https://x').hostname)
  return /^(PL|OLAK5uy_|RD|VL)[A-Za-z0-9_-]{10,}$/.test(s)
}
