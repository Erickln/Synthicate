import { useCallback, useEffect, useRef, useState } from 'react'
import type { YouTubeEvent } from 'react-youtube'
import { t } from '../../i18n/en'
import { endedOnTime, transitionFade } from '../../lib/crossfade'
import { TEST_HOOKS } from '../../lib/testHooks'
import { PlayerState } from '../../lib/playback'
import { isSilent, type VolumeState } from '../../lib/prefs'
import { expectedPositionMs, looksLikeAd, needsSeek, SYNC_INTERVAL_MS, type ListenStatus, type Timeline } from '../../lib/sync'
import type { QueueItem } from '../../types/ws'
import { DeckView } from '../DeckView'
import type { SafePlayer } from '../player'
import { useDecks } from '../useDecks'

/** A new track that hasn't started gets play() retried this often, this many times, before we
 *  conclude the browser blocked it and ask for a tap. Covers slow loads and windows that were in
 *  the background when the song changed (browsers may defer starting media there). */
const START_RETRY_MS = 2500
const START_RETRIES = 3
/** With crossfade on, a song that starts after the old one already ended fades in this fast. */
const FADE_IN_S = 2

/**
 * A guest's own player, following the host's timeline ("listen on this device").
 * Everything here is local: it never sends anything to the server, so a failure on this device
 * (no Premium -> ads, a blocked video, a stream error) can't affect the party. It shows a quiet
 * status line and tries again with the next song.
 */
export function ListenPlayer({ item, timeline, volume, crossfade = 0 }: { item: QueueItem | null; timeline: Timeline; volume: VolumeState; crossfade?: number }) {
  const [status, setStatus] = useState<ListenStatus>('idle')
  const statusRef = useRef<ListenStatus>('idle')
  const loadedRef = useRef<string | null>(null)
  const lastStateRef = useRef<number | null>(null)
  const lastTickRef = useRef<{ actual: number; at: number } | null>(null)
  const adTicksRef = useRef(0)
  const blockedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const live = useRef({ timeline, volume, crossfade })
  useEffect(() => {
    live.current = { timeline, volume, crossfade }
  }, [timeline, volume, crossfade])

  const setStatusBoth = useCallback((s: ListenStatus) => {
    statusRef.current = s
    setStatus(s)
  }, [])

  // YouTube's player remembers its own volume/mute (in youtube.com storage) and re-applies it when
  // a new video loads, so ours is re-applied whenever playback starts, not only before loading.
  const applyGain = useCallback((p: SafePlayer, gain: number) => {
    const v = live.current.volume
    p.setVolume(Math.round(v.level * gain))
    if (isSilent(v) || gain <= 0) p.mute() // slider at 0 counts as muted (see isSilent)
    else p.unMute()
  }, [])
  const playerRef = useRef<SafePlayer | null>(null)
  const decks = useDecks({
    playerRef,
    enabled: crossfade > 0,
    applyGain,
    onActiveReady: useCallback(() => {
      loadedRef.current = null
    }, []),
  })
  const { player, crossfade: startCrossfade, cut } = decks
  const gainOf = decks.gain
  const applyVolume = useCallback((p: SafePlayer) => applyGain(p, p === playerRef.current ? gainOf() : 1), [applyGain, gainOf])

  // One sync step: follow pause/play, detect ads, correct drift.
  const tick = useCallback(() => {
    const p = playerRef.current
    if (!p || !loadedRef.current) return
    const s = statusRef.current
    if (s === 'error' || s === 'blocked') return
    const tl = live.current.timeline
    const state = lastStateRef.current
    const now = Date.now()
    const actualMs = p.currentTime() * 1000
    if (tl.paused) {
      if (state === PlayerState.Playing || state === PlayerState.Buffering) p.pause()
      setStatusBoth('paused')
      lastTickRef.current = null
      return
    }
    // Stuck before starting (deferred in a background window, or slow): nudge it. ENDED is left
    // alone: this device finished early and simply waits for the host's next song.
    if (state === PlayerState.Paused || state === PlayerState.Cued || state === PlayerState.Unstarted) p.play()
    const prev = lastTickRef.current
    lastTickRef.current = { actual: actualMs, at: now }
    if (prev && looksLikeAd(prev.actual, actualMs, now - prev.at, state === PlayerState.Playing)) {
      adTicksRef.current++
      if (adTicksRef.current >= 2) setStatusBoth('ad')
      return
    }
    adTicksRef.current = 0
    if (s === 'ad') setStatusBoth('playing')
    const expected = expectedPositionMs(tl, now)
    if (state === PlayerState.Playing && needsSeek(expected, actualMs)) p.seek(expected / 1000)
  }, [setStatusBoth])

  useEffect(() => {
    const id = setInterval(tick, SYNC_INTERVAL_MS)
    return () => clearInterval(id)
  }, [tick])

  // Coming back to a window that was hidden or minimized: catch up right away.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        lastTickRef.current = null
        tick()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [tick])

  // Host paused, resumed or seeked: react right away instead of waiting for the next tick.
  useEffect(() => {
    lastTickRef.current = null
    tick()
  }, [timeline.paused, timeline.positionMs, timeline.receivedAt, tick])

  // Follow the current song: load it at the shared position.
  useEffect(() => {
    if (!player) return
    if (blockedTimerRef.current) clearTimeout(blockedTimerRef.current)
    if (!item) {
      cut()
      if (loadedRef.current) player.stop()
      loadedRef.current = null
      statusRef.current = 'idle' // shown status is derived from `item` below
      return
    }
    if (loadedRef.current === item.id) return
    const tl = live.current.timeline
    // Crossfade: the old song (if still going) fades out on the other deck while this one fades in.
    let target = player
    const cf = live.current.crossfade
    const st = lastStateRef.current
    if (loadedRef.current && cf > 0 && !tl.paused && statusRef.current !== 'blocked') {
      let fade = 0
      if (st === PlayerState.Playing) {
        const remaining = Number(player.raw.getDuration?.() ?? 0) - player.currentTime()
        fade = transitionFade(cf, remaining, endedOnTime(remaining, cf))
      } else if (st === PlayerState.Ended) {
        fade = Math.min(cf, FADE_IN_S) // the host has crossfade off: just a soft fade-in
      }
      const next = fade > 0 ? startCrossfade(fade * 1000) : null
      if (next) target = next
    }
    if (target === player) cut()
    loadedRef.current = item.id
    adTicksRef.current = 0
    lastTickRef.current = null
    applyVolume(target)
    if (tl.paused) {
      target.cue(item.song.videoId, expectedPositionMs(tl) / 1000)
      setStatusBoth('paused')
      return
    }
    target.load(item.song.videoId, expectedPositionMs(tl) / 1000)
    lastStateRef.current = PlayerState.Unstarted // the previous track's state no longer applies
    setStatusBoth('loading')
    // Make sure the new track really starts: retry play() a few times before asking for a tap.
    let attempt = 0
    const check = () => {
      const st = lastStateRef.current
      if (statusRef.current !== 'loading' || live.current.timeline.paused || st === PlayerState.Playing) return
      if (attempt < START_RETRIES) {
        attempt++
        if (st !== PlayerState.Buffering) {
          target.seek(expectedPositionMs(live.current.timeline) / 1000)
          target.play()
        }
        blockedTimerRef.current = setTimeout(check, START_RETRY_MS)
      } else if (st !== PlayerState.Buffering) {
        setStatusBoth('blocked')
      }
    }
    blockedTimerRef.current = setTimeout(check, START_RETRY_MS)
  }, [player, item, applyVolume, setStatusBoth, startCrossfade, cut])

  useEffect(
    () => () => {
      if (blockedTimerRef.current) clearTimeout(blockedTimerRef.current)
    },
    [],
  )

  // Local volume only.
  useEffect(() => {
    if (player) applyVolume(player)
  }, [player, volume, applyVolume])

  // Runs inside the tap: the user gesture lets this browser play with sound.
  function startListening() {
    const p = playerRef.current
    if (!p) return
    applyVolume(p)
    p.seek(expectedPositionMs(live.current.timeline) / 1000)
    p.play()
    setStatusBoth('loading')
  }

  // Test hook for the automated e2e tests (see lib/testHooks.ts). Left out of the app's build.
  useEffect(() => {
    if (!TEST_HOOKS || !player) return
    const w = window as unknown as { __synGuest?: unknown }
    w.__synGuest = {
      currentTime: () => player.currentTime(),
      lastState: () => lastStateRef.current,
      status: () => statusRef.current,
      volume: () => Number(player.raw.getVolume?.() ?? -1),
      muted: () => player.isMuted(),
      // Simulates YouTube's own remembered volume/mute overriding ours (as on a real browser).
      setRawVolume: (v: number, muted = false) => {
        player.raw.setVolume?.(v)
        if (muted) player.raw.mute()
        else player.raw.unMute()
      },
      simulateError: () => {
        player.stop()
        setStatusBoth('error')
      },
    }
    return () => {
      delete w.__synGuest
    }
  }, [player, setStatusBoth])

  const isCurrent = decks.isCurrent

  function onStateChange(e: YouTubeEvent<number>) {
    if (!isCurrent(e)) return
    lastStateRef.current = e.data
    const s = statusRef.current
    if (e.data === PlayerState.Playing) {
      const p = playerRef.current
      if (p) applyVolume(p) // every start of playback: new track, resume, after an ad
      decks.activePlaying() // a pending crossfade starts now
      if (s === 'loading' || s === 'blocked' || s === 'paused') setStatusBoth('playing')
    }
    if (e.data === PlayerState.Ended) setStatusBoth('idle') // the host's next song arrives shortly
  }

  function onError(e: YouTubeEvent<number>) {
    if (!isCurrent(e)) return
    // Silent and local: this device skips the song; everyone else keeps listening.
    console.info('listen-along: this device cannot play the current song', e.data)
    setStatusBoth('error')
  }

  const shown: ListenStatus = item ? status : 'idle'
  const line =
    shown === 'ad' ? t.listen.ad : shown === 'error' ? t.listen.error : shown === 'paused' ? t.listen.paused : shown === 'loading' ? t.listen.loading : null

  return (
    <div className="flex flex-col gap-2">
      <div
        className="relative aspect-video min-h-[200px] w-full min-w-[200px] overflow-hidden rounded-2xl bg-black ring-1 ring-white/10"
        data-testid="listen-player"
        data-status={shown}
        data-fading={decks.fading}
        data-crossfade={crossfade}
      >
        <DeckView view={decks.view} onStateChange={onStateChange} onError={onError} />
        {!item && <div className="absolute inset-0 flex items-center justify-center bg-surface px-4 text-center text-muted">{t.guest.nothingPlaying}</div>}
        {shown === 'blocked' && (
          // A bar, not a full overlay: the YouTube play button underneath stays tappable (some
          // browsers only start sound from a tap on the player itself).
          <button
            onClick={startListening}
            className="absolute inset-x-0 bottom-0 bg-accent py-3 text-base font-bold text-white shadow-lg"
            data-testid="tap-to-listen"
          >
            {t.listen.tapToStart}
          </button>
        )}
      </div>
      {line && (
        <p className="px-1 text-xs text-muted" role="status" data-testid="listen-status">
          {line}
        </p>
      )}
    </div>
  )
}
