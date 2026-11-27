import { useEffect, useLayoutEffect, useRef } from 'react'
import { useRoomStore } from '../stores/roomStore'
import type { QueueItem } from '../types/ws'
import { diffQueue } from './diff'
import { FxEngine } from './engine'
import { useEffectsPrefs } from './prefs'
import { effectSet } from './registry'
import type { Rect } from './types'

/** Queue rows carry data-item-id; where is each one on screen right now? */
function measureRows(): Map<string, Rect> {
  const out = new Map<string, Rect>()
  document.querySelectorAll<HTMLElement>('[data-item-id]').forEach((el) => {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) out.set(el.dataset.itemId as string, { x: r.left, y: r.top, w: r.width, h: r.height })
  })
  return out
}

const onScreen = (r: Rect | undefined): r is Rect => !!r && r.y + r.h > 0 && r.y < window.innerHeight && r.w > 0

/**
 * Full-screen, click-through animation layer. Watches the queue and plays the chosen set's
 * vote / add / remove animation at the row concerned. Off unless unlocked (secret feature).
 */
export function EffectsLayer() {
  const { enabled, set, intensity } = useEffectsPrefs()
  const queue = useRoomStore((s) => s.queue)
  const synced = useRoomStore((s) => s.synced)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ghostsRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<FxEngine | null>(null)
  const prevQueue = useRef<QueueItem[] | null>(null)
  const rects = useRef<Map<string, Rect>>(new Map())
  const fired = useRef(0)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!enabled || !canvasRef.current || !ghostsRef.current) return
    const engine = new FxEngine(canvasRef.current, ghostsRef.current)
    engineRef.current = engine
    const onResize = () => engine.resize()
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      engine.destroy()
      engineRef.current = null
    }
  }, [enabled])

  // Keep row positions fresh while scrolling (a removed row burns where it last was).
  useEffect(() => {
    if (!enabled) return
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        rects.current = measureRows()
      })
    }
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      cancelAnimationFrame(frame)
    }
  }, [enabled])

  useLayoutEffect(() => {
    const prev = prevQueue.current
    const before = rects.current
    prevQueue.current = synced ? queue : null
    rects.current = measureRows()
    const engine = engineRef.current
    if (!enabled || !engine || !prev) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const fx = effectSet(set, reduced)
    const api = engine.api(intensity)
    const now = rects.current
    const bump = () => {
      fired.current += 1
      rootRef.current?.setAttribute('data-effects-count', String(fired.current))
    }
    for (const ev of diffQueue(prev, queue)) {
      if (ev.type === 'remove') {
        const rect = before.get(ev.id)
        if (!onScreen(rect)) continue
        // A song leaving the queue because it started playing isn't a removal: now_playing may
        // arrive just after queue_updated, so decide a moment later. Through the engine's tracked
        // timers, so turning the effects off (or leaving the page) cancels it.
        api.later(350, () => {
          if (useRoomStore.getState().nowPlaying?.id === ev.id) return
          fx.remove(api, rect, ev.ghost)
          bump()
        })
        continue
      }
      const rect = now.get(ev.id)
      if (!onScreen(rect)) continue
      if (ev.type === 'vote') fx.vote(api, rect)
      else fx.add(api, rect)
      bump()
    }
  }, [queue, synced, enabled, set, intensity])

  return (
    <div ref={rootRef} className="pointer-events-none fixed inset-0 z-[45]" aria-hidden data-testid="effects-layer" data-effects={enabled ? 'on' : 'off'} data-effects-count={0}>
      {enabled && (
        <>
          <div ref={ghostsRef} className="absolute inset-0 overflow-hidden" />
          <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
        </>
      )}
    </div>
  )
}
