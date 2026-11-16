// All animation sets. To add one: write effects/sets/<name>.ts implementing EffectSet, list it here.
import { festival } from './sets/festival'
import { subtle } from './sets/subtle'
import type { EffectSet } from './types'

export const EFFECT_SETS: EffectSet[] = [festival, subtle]

export function effectSet(id: string, reducedMotion = false): EffectSet {
  if (reducedMotion) return subtle
  return EFFECT_SETS.find((s) => s.id === id) ?? festival
}
