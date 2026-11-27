// Per-device Chaos Mode settings. Secret: locked until the lyrics are toggled 10 times in a row.
import { create } from 'zustand'
import { readKey, writeKey } from '../../lib/storage'
import { clampLevel } from './chaos'

export interface ChaosPrefs {
  /** Found the secret once: the 🎉 menu stays available. */
  unlocked: boolean
  enabled: boolean
  /** 0 (Subtle) … 4 (Very, Very Annoying). */
  level: number
}

const KEY = 'syn.chaos'
const DEFAULTS: ChaosPrefs = { unlocked: false, enabled: false, level: 1 }

export function parseChaosPrefs(raw: string | null): ChaosPrefs {
  try {
    const v = JSON.parse(raw ?? '') as Partial<ChaosPrefs>
    return { unlocked: v.unlocked === true, enabled: v.enabled === true, level: typeof v.level === 'number' ? clampLevel(v.level) : DEFAULTS.level }
  } catch {
    return { ...DEFAULTS }
  }
}

interface ChaosStore extends ChaosPrefs {
  update: (patch: Partial<ChaosPrefs>) => void
}

export const useChaosPrefs = create<ChaosStore>((set, get) => ({
  ...parseChaosPrefs(readKey(KEY)),
  update: (patch) => {
    set(patch)
    const { unlocked, enabled, level } = get()
    writeKey(KEY, JSON.stringify({ unlocked, enabled, level }))
  },
}))
