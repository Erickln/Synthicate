// Resizable two-column split: pure helpers (unit-tested) + per-device persistence.
import { readKey, writeKey } from './storage'

export const SPLIT_MIN = 30
export const SPLIT_MAX = 75

export const clampSplit = (pct: number): number => Math.round(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, pct)) * 10) / 10

/** Left column % for a pointer at clientX inside a container spanning [left, left + width]. */
export const splitFromPointer = (clientX: number, left: number, width: number): number => clampSplit(((clientX - left) / Math.max(width, 1)) * 100)

export function loadSplit(key: string, fallback: number): number {
  const v = Number(readKey(key))
  return Number.isFinite(v) && v > 0 ? clampSplit(v) : fallback
}

export const saveSplit = (key: string, pct: number): void => writeKey(key, String(clampSplit(pct)))
