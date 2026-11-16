// "Subtle": soft glows and pulses (also used for users who prefer reduced motion).
import type { EffectSet } from '../types'

const ring = (hue: number) => ({ vx: 0, vy: 0, life: 40, maxLife: 40, size: 10, grow: 1.6, hue, light: 70, shape: 'ring' as const })

export const subtle: EffectSet = {
  id: 'subtle',
  name: 'Subtle',
  vote(fx, r) {
    fx.spawn({ x: r.x + r.w - 40, y: r.y + r.h / 2, ...ring(330) })
    for (let i = 0; i < Math.round(8 * fx.scale); i++) {
      const a = (i / 8) * Math.PI * 2
      fx.spawn({ x: r.x + r.w - 40, y: r.y + r.h / 2, vx: Math.cos(a) * 1.2, vy: Math.sin(a) * 1.2, life: 35, maxLife: 35, size: 2, hue: 320, light: 75, shape: 'dot', drag: 0.95 })
    }
  },
  add(fx, r) {
    fx.spawn({ x: r.x + r.w / 2, y: r.y + r.h / 2, ...ring(50), size: 20 })
  },
  remove(fx, r, ghost) {
    fx.ghost(r, ghost, 'fx-fade', 600)
  },
}
