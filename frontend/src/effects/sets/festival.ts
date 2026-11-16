// "Festival": colorful fireworks for a vote, a burning row for a removal, sparkles for an add.
import type { EffectSet, FxApi, Rect } from '../types'

const rand = (a: number, b: number) => a + Math.random() * (b - a)
const PALETTES = [
  [330, 345, 300], // pink / magenta
  [265, 285, 220], // violet / indigo
  [190, 175, 210], // cyan / sky
  [45, 30, 55], // gold
  [140, 160, 95], // green
]

/** One firework shell: a bright flash, a ring and a sphere of trailing sparks. */
function burst(fx: FxApi, x: number, y: number) {
  const palette = PALETTES[Math.floor(Math.random() * PALETTES.length)]
  const n = Math.round(70 * fx.scale)
  fx.spawn({ x, y, vx: 0, vy: 0, life: 14, maxLife: 14, size: 26, hue: palette[0], light: 85, shape: 'dot' })
  fx.spawn({ x, y, vx: 0, vy: 0, life: 34, maxLife: 34, size: 6, grow: 3.2, hue: palette[1], shape: 'ring' })
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rand(-0.08, 0.08)
    const speed = rand(2.2, 6.2)
    fx.spawn({
      x,
      y,
      vx: Math.cos(a) * speed,
      vy: Math.sin(a) * speed,
      life: Math.round(rand(55, 95)),
      maxLife: 95,
      size: rand(1.6, 3),
      hue: palette[i % palette.length] + rand(-10, 10),
      light: rand(55, 72),
      gravity: 0.045,
      drag: 0.975,
      shape: 'spark',
      trail: true,
      flicker: i % 3 === 0,
    })
  }
}

/** A rocket rising from the row that pops into a shell. */
function rocket(fx: FxApi, x: number, y: number, toY: number) {
  const frames = 26
  const vy = (toY - y) / frames
  for (let f = 0; f < frames; f += 2) {
    fx.later(f * 16, () => fx.spawn({ x: x + rand(-1, 1), y: y + vy * f, vx: rand(-0.3, 0.3), vy: 0.6, life: 22, maxLife: 22, size: 2, hue: 40, light: 70, shape: 'spark', flicker: true }))
  }
  fx.later(frames * 16, () => burst(fx, x, toY))
}

export const festival: EffectSet = {
  id: 'festival',
  name: 'Festival',

  vote(fx, r: Rect) {
    const cx = r.x + r.w * 0.5
    const shells = fx.scale >= 1.5 ? 4 : fx.scale <= 0.5 ? 1 : 3
    burst(fx, r.x + r.w - 40, r.y + r.h / 2) // right at the vote button
    for (let i = 1; i < shells; i++) {
      const x = cx + rand(-r.w * 0.4, r.w * 0.4)
      fx.later(i * 170, () => rocket(fx, x, r.y + r.h / 2, Math.max(40, r.y - rand(40, 160))))
    }
  },

  add(fx, r: Rect) {
    const n = Math.round(34 * fx.scale)
    for (let i = 0; i < n; i++) {
      const edge = Math.random()
      const x = edge < 0.5 ? r.x + Math.random() * r.w : edge < 0.75 ? r.x : r.x + r.w
      const y = edge < 0.5 ? (Math.random() < 0.5 ? r.y : r.y + r.h) : r.y + Math.random() * r.h
      fx.later(rand(0, 450), () =>
        fx.spawn({ x, y, vx: rand(-0.4, 0.4), vy: rand(-1.1, -0.2), life: Math.round(rand(40, 75)), maxLife: 75, size: rand(3, 7), hue: rand(40, 60), light: rand(70, 90), shape: 'star', flicker: true, drag: 0.98 }),
      )
    }
    fx.spawn({ x: r.x + r.w / 2, y: r.y + r.h / 2, vx: 0, vy: 0, life: 30, maxLife: 30, size: Math.min(r.w, 120) / 3, grow: 2.5, hue: 50, light: 80, shape: 'ring' })
  },

  remove(fx, r: Rect, ghost) {
    fx.ghost(r, ghost, 'fx-burn', 1300)
    const n = Math.round(110 * fx.scale)
    for (let i = 0; i < n; i++) {
      // The fire front sweeps left → right across the row.
      const delay = (i / n) * 900
      const x = r.x + (i / n) * r.w + rand(-12, 12)
      fx.later(delay, () => {
        fx.spawn({ x, y: r.y + r.h * rand(0.3, 1), vx: rand(-0.4, 0.4), vy: rand(-2.6, -1.2), life: Math.round(rand(26, 48)), maxLife: 48, size: rand(8, 18), hue: rand(35, 50), shape: 'flame', drag: 0.97 })
        if (i % 3 === 0) fx.spawn({ x, y: r.y + r.h / 2, vx: rand(-0.8, 0.8), vy: rand(-2.5, -0.8), life: Math.round(rand(50, 90)), maxLife: 90, size: rand(1.2, 2.2), hue: rand(20, 40), light: 60, shape: 'spark', flicker: true, gravity: -0.01 })
        if (i % 6 === 0) fx.spawn({ x, y: r.y + rand(0, r.h * 0.5), vx: rand(-0.3, 0.3), vy: rand(-1.2, -0.5), life: Math.round(rand(60, 100)), maxLife: 100, size: rand(14, 26), hue: 0, light: 55, shape: 'smoke', drag: 0.99 })
      })
    }
  },
}
