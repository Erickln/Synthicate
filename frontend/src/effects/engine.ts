// A tiny particle engine: one full-screen canvas, one requestAnimationFrame loop that runs only
// while particles are alive (idle = zero cost), plus DOM "ghosts" for removed rows.
import type { Ghost } from './diff'
import type { FxApi, Particle, Rect } from './types'

const MAX_PARTICLES = 2500

export class FxEngine {
  private ctx: CanvasRenderingContext2D | null
  private particles: Particle[] = []
  private prev = new WeakMap<Particle, { x: number; y: number }>()
  private raf = 0
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private destroyed = false
  private canvas: HTMLCanvasElement
  private ghosts: HTMLElement

  constructor(canvas: HTMLCanvasElement, ghosts: HTMLElement) {
    this.canvas = canvas
    this.ghosts = ghosts
    this.ctx = canvas.getContext('2d')
    this.resize()
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.canvas.width = Math.round(window.innerWidth * dpr)
    this.canvas.height = Math.round(window.innerHeight * dpr)
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  api(scale: number): FxApi {
    return {
      scale,
      spawn: (p) => this.spawn(p),
      later: (ms, fn) => {
        if (this.destroyed) return
        const id = setTimeout(() => {
          this.timers.delete(id)
          fn()
        }, ms)
        this.timers.add(id)
      },
      ghost: (rect, ghost, className, durationMs) => this.ghost(rect, ghost, className, durationMs),
    }
  }

  spawn(p: Particle) {
    // After destroy() (effects turned off, page left) nothing may start a new frame loop.
    if (this.destroyed || this.particles.length >= MAX_PARTICLES) return
    this.particles.push(p)
    if (!this.raf) this.raf = requestAnimationFrame(this.tick)
  }

  private ghost(rect: Rect, g: Ghost, className: string, durationMs: number) {
    if (this.destroyed) return
    const el = document.createElement('div')
    el.className = `fx-ghost ${className}`
    el.style.cssText = `left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px;animation-duration:${durationMs}ms`
    if (g.thumbnail) {
      const img = document.createElement('img')
      img.src = g.thumbnail
      img.alt = ''
      img.referrerPolicy = 'no-referrer'
      img.onerror = () => img.remove() // never a broken-image icon
      el.appendChild(img)
    }
    const title = document.createElement('span')
    title.textContent = g.title
    el.appendChild(title)
    this.ghosts.appendChild(el)
    const id = setTimeout(() => {
      this.timers.delete(id)
      el.remove()
    }, durationMs + 50)
    this.timers.add(id)
  }

  private tick = () => {
    const ctx = this.ctx
    this.raf = 0
    if (!ctx) return
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight)
    ctx.globalCompositeOperation = 'lighter'
    const alive: Particle[] = []
    for (const p of this.particles) {
      const last = { x: p.x, y: p.y }
      p.vx *= p.drag ?? 1
      p.vy = p.vy * (p.drag ?? 1) + (p.gravity ?? 0)
      p.x += p.vx
      p.y += p.vy
      p.life -= 1
      if (p.shape === 'ring') p.size += p.grow ?? 1
      if (p.life > 0) {
        this.draw(ctx, p, this.prev.get(p) ?? last)
        this.prev.set(p, last)
        alive.push(p)
      }
    }
    ctx.globalCompositeOperation = 'source-over'
    this.particles = alive
    if (alive.length) this.raf = requestAnimationFrame(this.tick)
  }

  private draw(ctx: CanvasRenderingContext2D, p: Particle, last: { x: number; y: number }) {
    const t = p.life / p.maxLife // 1 → 0
    let alpha = Math.min(1, t * 1.6)
    if (p.flicker) alpha *= 0.55 + Math.random() * 0.45
    const sat = p.sat ?? 100
    const light = p.light ?? 60
    const color = (a: number) => `hsla(${p.hue}, ${sat}%, ${light}%, ${a})`
    switch (p.shape) {
      case 'spark': {
        if (p.trail) {
          ctx.strokeStyle = color(alpha * 0.6)
          ctx.lineWidth = p.size * 0.7
          ctx.beginPath()
          ctx.moveTo(last.x - p.vx * 2, last.y - p.vy * 2)
          ctx.lineTo(p.x, p.y)
          ctx.stroke()
        }
        ctx.fillStyle = color(alpha)
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size * (0.5 + t * 0.5), 0, Math.PI * 2)
        ctx.fill()
        break
      }
      case 'dot': {
        ctx.fillStyle = color(alpha)
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        ctx.fill()
        break
      }
      case 'star': {
        const r = p.size * (0.6 + 0.4 * Math.sin((1 - t) * Math.PI))
        ctx.fillStyle = color(alpha)
        ctx.beginPath()
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4
          const rr = i % 2 === 0 ? r : r * 0.28
          ctx.lineTo(p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr)
        }
        ctx.closePath()
        ctx.fill()
        break
      }
      case 'flame': {
        // Hot yellow → orange → deep red as it rises and cools.
        const hue = p.hue - (1 - t) * 40
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size)
        g.addColorStop(0, `hsla(${hue + 20}, 100%, 70%, ${alpha})`)
        g.addColorStop(1, `hsla(${hue}, 100%, 45%, 0)`)
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        ctx.fill()
        break
      }
      case 'smoke': {
        // Soft puff: a radial gradient that grows and fades (no hard edge).
        ctx.globalCompositeOperation = 'source-over'
        const r = p.size * (2.2 - t * 1.2)
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r)
        g.addColorStop(0, `hsla(0, 0%, ${light}%, ${alpha * 0.14})`)
        g.addColorStop(1, `hsla(0, 0%, ${light}%, 0)`)
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalCompositeOperation = 'lighter'
        break
      }
      case 'ring': {
        ctx.strokeStyle = color(alpha * 0.8)
        ctx.lineWidth = 2 + t * 3
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        ctx.stroke()
        break
      }
    }
  }

  destroy() {
    this.destroyed = true
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.timers.forEach(clearTimeout)
    this.timers.clear()
    this.particles = []
    this.ghosts.replaceChildren()
  }
}
