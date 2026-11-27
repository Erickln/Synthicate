import { useEffect, useRef } from 'react'
import { FxEngine } from '../engine'
import type { FxApi } from '../types'
import { chaosLevel, INTERACTIVE, throttle, wiggleFrames, type ChaosLevel } from './chaos'
import { useChaosPrefs } from './prefs'

const rand = (a: number, b: number) => a + Math.random() * (b - a)
const HUES = [330, 285, 200, 45, 140, 15]

/** A confetti burst from (x, y): colorful pieces thrown up and out, falling with gravity. */
function confetti(fx: FxApi, x: number, y: number, n: number) {
  for (let i = 0; i < n; i++) {
    const a = rand(-Math.PI, 0) // upward half
    const speed = rand(2.5, 8)
    const life = Math.round(rand(40, 75))
    fx.spawn({
      x,
      y,
      vx: Math.cos(a) * speed,
      vy: Math.sin(a) * speed,
      life,
      maxLife: life,
      size: rand(2.5, 5),
      hue: HUES[Math.floor(Math.random() * HUES.length)],
      light: rand(55, 70),
      gravity: 0.18,
      drag: 0.97,
      shape: Math.random() < 0.6 ? 'dot' : 'spark',
    })
  }
}

/**
 * Chaos Mode (secret, per device): buttons, links and fields wiggle and burst confetti when you
 * click, hover or type. One listener per event type on the document, only while it's on; turning it
 * off (or leaving the page) removes them, cancels every running animation and destroys the particle
 * engine, so nothing keeps running.
 */
export function ChaosLayer() {
  const { enabled, level } = useChaosPrefs()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ghostsRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const ghosts = ghostsRef.current
    const root = rootRef.current
    if (!enabled || !canvas || !ghosts) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const l: ChaosLevel = chaosLevel(level, reduced)
    const engine = new FxEngine(canvas, ghosts)
    const fx = engine.api(1)
    const running = new Set<Animation>()
    const lastHover = { at: 0 }
    const lastType = { at: 0 }
    const lastShake = { at: 0 }
    let hovered: Element | null = null
    let bursts = 0
    const count = () => root?.setAttribute('data-chaos-bursts', String(++bursts))

    const animate = (el: Element, frames: Keyframe[], ms: number) => {
      if (typeof (el as HTMLElement).animate !== 'function') return
      const anim = (el as HTMLElement).animate(frames, { duration: ms, easing: 'ease-out', composite: 'add' })
      running.add(anim)
      const done = () => running.delete(anim)
      anim.onfinish = done
      anim.oncancel = done
    }
    const wiggle = (el: Element) => animate(el, wiggleFrames(l), l.wiggleMs)
    const center = (el: Element) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    }
    const target = (e: Event) => (e.target instanceof Element ? e.target.closest(INTERACTIVE) : null)

    const onClick = (e: MouseEvent) => {
      const el = target(e)
      if (!el) return
      wiggle(el)
      const p = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : center(el)
      confetti(fx, p.x, p.y, l.clickConfetti)
      count()
      if (l.shakePx > 0 && throttle(lastShake, performance.now(), 700)) {
        const s = l.shakePx
        animate(document.body, [{ transform: 'translate(0,0)' }, { transform: `translate(${-s}px,${s / 2}px)` }, { transform: `translate(${s}px,${-s / 2}px)` }, { transform: `translate(${-s / 2}px,0)` }, { transform: 'translate(0,0)' }], 380)
      }
    }
    const onOver = (e: PointerEvent) => {
      const el = target(e)
      if (!el || el === hovered) return
      hovered = el
      if (!throttle(lastHover, performance.now(), l.hoverEveryMs)) return
      wiggle(el)
      if (l.hoverConfetti > 0) {
        const p = center(el)
        confetti(fx, p.x, p.y, l.hoverConfetti)
        count()
      }
    }
    const onOut = (e: PointerEvent) => {
      if (hovered && e.target instanceof Node && hovered.contains(e.target)) hovered = null
    }
    const onInput = (e: Event) => {
      const el = target(e)
      if (!el || !throttle(lastType, performance.now(), l.typeEveryMs)) return
      wiggle(el)
      if (l.typeConfetti > 0) {
        const p = center(el)
        confetti(fx, p.x, p.y, l.typeConfetti)
        count()
      }
    }
    const onResize = () => engine.resize()

    document.addEventListener('click', onClick, true)
    document.addEventListener('pointerover', onOver, true)
    document.addEventListener('pointerout', onOut, true)
    document.addEventListener('input', onInput, true)
    window.addEventListener('resize', onResize)
    root?.setAttribute('data-chaos', 'on')
    return () => {
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('pointerover', onOver, true)
      document.removeEventListener('pointerout', onOut, true)
      document.removeEventListener('input', onInput, true)
      window.removeEventListener('resize', onResize)
      running.forEach((a) => a.cancel())
      running.clear()
      engine.destroy()
      hovered = null
      root?.setAttribute('data-chaos', 'off')
    }
  }, [enabled, level])

  return (
    <div ref={rootRef} className="pointer-events-none fixed inset-0 z-[46]" aria-hidden data-testid="chaos-layer" data-chaos="off" data-chaos-bursts={0} data-chaos-level={level}>
      {enabled && (
        <>
          <div ref={ghostsRef} className="absolute inset-0 overflow-hidden" />
          <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
        </>
      )}
    </div>
  )
}
