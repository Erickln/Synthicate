// Two YouTube players ("decks") so one song can fade out while the next fades in (crossfade).
// Only the active deck is "the player": it reports, follows the timeline and receives events.
// The other one only ever plays the outgoing song while it fades, then stops.
// With crossfade Off only one deck is mounted, exactly like before.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { YouTubeEvent } from 'react-youtube'
import { fadeGains, START_TIMEOUT_MS } from '../lib/crossfade'
import { iframeAlive, makeSafe, type RawPlayer, type SafePlayer } from './player'

const RAMP_TICK_MS = 100
/** The watchdog (see useDecks) checks often at first, then keeps trying slowly, forever. */
const WATCHDOG_FAST_MS = 8000
const WATCHDOG_SLOW_MS = 30000
const WATCHDOG_FAST_FOR_MS = 60000
/** A recreated player gets this long to come up before it's recreated again. */
const RECREATE_AFTER_MS = 20000
/** Reloading the API script more often than this doesn't help (and each try is a <script> tag). */
const SCRIPT_RETRIES = 5
const RETRY_SCRIPT_ID = 'syn-yt-api-retry'

interface Options {
  /** The owner's ref to the active deck's player (kept up to date by the decks). */
  playerRef: RefObject<SafePlayer | null>
  /** Crossfade setting (seconds, 0 = Off): mounts the second deck when on. */
  enabled: boolean
  /** Apply this device's volume to a player at a gain (0–1). */
  applyGain: (p: SafePlayer, gain: number) => void
  /** The active deck's player became ready (fresh: nothing loaded). */
  onActiveReady: (p: SafePlayer) => void
}

export interface Decks {
  /** The active deck (state, for effects). */
  player: SafePlayer | null
  /** Is this event from the active deck? */
  isCurrent: (e: YouTubeEvent<number>) => boolean
  /** Current gain of the active deck (below 1 while it fades in). */
  gain: () => number
  /**
   * Hand the active deck over to the outgoing song: it keeps playing and fades out over fadeMs once
   * the new song (loaded by the caller into the returned deck) starts. Null when the other deck
   * isn't ready: the caller then just switches songs on the active deck.
   */
  crossfade: (fadeMs: number) => SafePlayer | null
  /** Call when the active deck reports PLAYING: starts a pending fade. */
  activePlaying: () => void
  /** Stop any fade right away (old deck silent, new one at full volume). */
  cut: () => void
  /** True while two songs overlap. */
  fading: boolean
  /** Pass to <DeckView>. */
  view: DeckViewState
}

export function useDecks({ playerRef, enabled, applyGain, onActiveReady }: Options): Decks {
  const decksRef = useRef<(SafePlayer | null)[]>([null, null])
  const [player, setPlayer] = useState<SafePlayer | null>(null)
  const [active, setActive] = useState(0)
  const activeRef = useRef(0)
  const [shown, setShown] = useState(0) // the deck whose video is visible
  const [fading, setFading] = useState(false)
  const [ready, setReady] = useState<boolean[]>([false, false])
  const [fadeMs, setFadeMs] = useState(0)
  const gainRef = useRef(1)
  const fadeRef = useRef<{ old: SafePlayer; ms: number; startedAt: number | null } | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const live = useRef({ applyGain, onActiveReady })
  useEffect(() => {
    live.current = { applyGain, onActiveReady }
  }, [applyGain, onActiveReady])

  const clearTimers = () => {
    if (timerRef.current) clearInterval(timerRef.current)
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    timerRef.current = timeoutRef.current = null
  }

  const finish = useCallback(() => {
    clearTimers()
    const f = fadeRef.current
    fadeRef.current = null
    if (f) {
      f.old.mute()
      f.old.stop()
    }
    gainRef.current = 1
    const p = playerRef.current
    if (p) live.current.applyGain(p, 1)
    setShown(activeRef.current)
    setFading(false)
  }, [playerRef])

  useEffect(() => () => clearTimers(), [])

  const startRamp = useCallback(() => {
    const f = fadeRef.current
    if (!f || f.startedAt !== null) return
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    f.startedAt = Date.now()
    setShown(activeRef.current)
    const step = () => {
      const cur = fadeRef.current
      const p = playerRef.current
      if (!cur || cur.startedAt === null || !p) return
      const progress = (Date.now() - cur.startedAt) / Math.max(cur.ms, 1)
      if (progress >= 1) return finish()
      const g = fadeGains(progress)
      gainRef.current = g.in
      live.current.applyGain(cur.old, g.out)
      live.current.applyGain(p, g.in)
    }
    step()
    timerRef.current = setInterval(step, RAMP_TICK_MS)
  }, [finish, playerRef])

  const crossfade = useCallback(
    (ms: number): SafePlayer | null => {
      if (fadeRef.current) finish() // a fade still running: end it first
      const next = 1 - activeRef.current
      const target = decksRef.current[next]
      const old = playerRef.current
      if (!target || !old || ms <= 0 || !iframeAlive(target.raw)) return null
      activeRef.current = next
      setActive(next)
      playerRef.current = target
      setPlayer(target)
      gainRef.current = 0
      fadeRef.current = { old, ms, startedAt: null }
      setFadeMs(ms)
      setFading(true)
      // The new song never started (blocked, or a phone that plays one video at a time): cut.
      timeoutRef.current = setTimeout(finish, START_TIMEOUT_MS)
      return target
    },
    [finish, playerRef],
  )

  const onReady = (i: number) => (e: YouTubeEvent) => {
    const raw = e.target as unknown as RawPlayer
    if (!iframeAlive(raw)) return // stale instance from a StrictMode double mount
    const safe = makeSafe(raw)
    decksRef.current[i] = safe
    setReady((r) => (r[i] ? r : r.map((v, k) => (k === i ? true : v))))
    if (i === activeRef.current) {
      playerRef.current = safe
      setPlayer(safe)
      live.current.onActiveReady(safe)
    }
  }

  const isCurrent = useCallback((e: YouTubeEvent<number>) => playerRef.current?.raw === (e.target as unknown), [playerRef])
  const gain = useCallback(() => gainRef.current, [])

  // Watchdog: the YouTube player library loads its API script once and never retries. If that
  // request fails (a network blip while the page opens), no player ever starts and the party is
  // silent until someone reloads. So while the active player isn't ready: load the API script
  // again (the library's pending players start when it arrives), and if the API is there but the
  // player still didn't come up, recreate the player.
  const [epoch, setEpoch] = useState(0)
  useEffect(() => {
    if (player) return
    const since = Date.now()
    let lastRecreate = since
    let scriptTries = 0
    let timer: ReturnType<typeof setTimeout>
    const check = () => {
      if (playerRef.current) return
      const now = Date.now()
      const yt = (window as unknown as { YT?: { Player?: unknown } }).YT
      if (typeof yt?.Player !== 'function') {
        if (scriptTries < SCRIPT_RETRIES) {
          scriptTries++
          console.warn('The YouTube player API did not load; trying again')
          // One retry tag at a time: the previous attempt's is replaced, never piled up.
          document.getElementById(RETRY_SCRIPT_ID)?.remove()
          const script = document.createElement('script')
          script.id = RETRY_SCRIPT_ID
          script.src = 'https://www.youtube.com/iframe_api'
          script.async = true
          document.head.appendChild(script)
        }
      } else if (now - lastRecreate >= RECREATE_AFTER_MS) {
        console.warn('The YouTube player did not start; recreating it')
        lastRecreate = now
        decksRef.current = [null, null] // the old players are destroyed with their iframes: drop them
        setEpoch((e) => e + 1)
        return // the new player's own watchdog run takes over
      }
      timer = setTimeout(check, now - since < WATCHDOG_FAST_FOR_MS ? WATCHDOG_FAST_MS : WATCHDOG_SLOW_MS)
    }
    timer = setTimeout(check, WATCHDOG_FAST_MS)
    return () => clearTimeout(timer)
  }, [player, playerRef, epoch])

  // The second deck only exists while crossfade is on (or still holds the active/outgoing song).
  const mounted = [true, enabled || active === 1 || fading]
  const secondMounted = mounted[1]
  const [wasMounted, setWasMounted] = useState(secondMounted)
  if (wasMounted !== secondMounted) {
    // Adjusting state during render (not in an effect): an unmounted deck is no longer ready.
    setWasMounted(secondMounted)
    if (!secondMounted) setReady((r) => [r[0], false])
  }
  useEffect(() => {
    if (!secondMounted) decksRef.current[1] = null
  }, [secondMounted])

  const view: DeckViewState = { mounted, ready, shown, active, fading, fadeMs, epoch, onReady }
  return {
    player,
    isCurrent,
    gain,
    crossfade,
    activePlaying: startRamp,
    cut: finish,
    fading,
    view,
  }
}

export interface DeckViewState {
  /** Bumped by the watchdog to recreate a player that never came up. */
  epoch: number
  mounted: boolean[]
  ready: boolean[]
  shown: number
  active: number
  fading: boolean
  fadeMs: number
  onReady: (i: number) => (e: YouTubeEvent) => void
}
