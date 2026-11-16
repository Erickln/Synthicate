// Per-device animation settings. Secret feature: OFF until unlocked with the logo (see unlock.ts).
import { create } from 'zustand'
import { readKey, writeKey } from '../lib/storage'

export const INTENSITIES = [0.5, 1, 1.5] as const
export type Intensity = (typeof INTENSITIES)[number]

export interface EffectsPrefs {
  enabled: boolean
  /** Id of the animation set (see registry.ts). */
  set: string
  intensity: Intensity
}

const KEY = 'syn.effects'
const DEFAULTS: EffectsPrefs = { enabled: false, set: 'festival', intensity: 1 }

export function parseEffectsPrefs(raw: string | null): EffectsPrefs {
  try {
    const v = JSON.parse(raw ?? '') as Partial<EffectsPrefs>
    return {
      enabled: v.enabled === true,
      set: typeof v.set === 'string' && v.set ? v.set : DEFAULTS.set,
      intensity: (INTENSITIES as readonly number[]).includes(v.intensity as number) ? (v.intensity as Intensity) : DEFAULTS.intensity,
    }
  } catch {
    return { ...DEFAULTS }
  }
}

interface EffectsStore extends EffectsPrefs {
  update: (patch: Partial<EffectsPrefs>) => void
}

export const useEffectsPrefs = create<EffectsStore>((set, get) => ({
  ...parseEffectsPrefs(readKey(KEY)),
  update: (patch) => {
    set(patch)
    const { enabled, set: s, intensity } = get()
    writeKey(KEY, JSON.stringify({ enabled, set: s, intensity }))
  },
}))
