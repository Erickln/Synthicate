import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import type { YouTubeEvent } from 'react-youtube'
import { t } from '../../i18n/en'
import { shouldStartNext, transitionFade } from '../../lib/crossfade'
import { TEST_HOOKS } from '../../lib/testHooks'
import { PlayerState, queueKey, reactToState, shouldKickOff } from '../../lib/playback'
import { isSilent, type VolumeState } from '../../lib/prefs'
import { expectedPositionMs, type Timeline } from '../../lib/sync'
import type { SendFn } from '../../hooks/useRoomConnection'
import type { QueueItem } from '../../types/ws'
import { DeckView } from '../DeckView'
import { useDecks } from '../useDecks'
import type { SafePlayer } from '../player'

export interface HostPlayerHandle {
  pause(): void
  resume(): void
}

/** How long after a load to check that the host really plays with sound. */
const SOUND_CHECK_MS = 2500
/** Host timeline heartbeat (audible tabs aren't throttled, per the Phase 0 findings). */
const HEARTBEAT_MS = 5000
/** The host seeks to a server-commanded position (e.g. a restart) when it's further off than this. */
const FOLLOW_TOLERANCE_MS = 2000

interface Props {
  ref?: Ref<HostPlayerHandle>
  send: SendFn
  nowPlaying: QueueItem | null
  queue: QueueItem[]
  timeline: Timeline
  volume: VolumeState
  /** This screen's crossfade in seconds (0 = Off). */
  crossfade?: number
}

/** How often the host checks whether it's time to start the next song (crossfade). */
const EARLY_CHECK_MS = 250

/**
 * The Host player is the party's master timeline: it starts on its own, reports its position
 * (guests' players follow it) and asks the server for the next song when one ends.
 * Browsers may block sound until the first click: then it keeps playing muted (so the timeline
 * runs) and shows a "Click anywhere for sound" banner. It never stays silently muted.
 */
export function HostPlayer({ ref, send, nowPlaying, queue, timeline, volume, crossfade = 0 }: Props) {
  const [soundBlocked, setSoundBlocked] = useState(false)
  const soundBlockedRef = useRef(false)

  const loadedRef = useRef<string | null>(null)
  const lastStateRef = useRef<number | null>(null)
  const lastKickRef = useRef<string | null>(null)
  const soundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // A song was just loaded and hasn't started yet (see reactToState).
  const startingRef = useRef(false)
  // The song we asked to end early (crossfade): its change is "on time", so it gets the full fade.
  const earlyPopRef = useRef<string | null>(null)

  const live = useRef({ send, timeline, volume, queue, crossfade })
  useEffect(() => {
    live.current = { send, timeline, volume, queue, crossfade }
  }, [send, timeline, volume, queue, crossfade])

  // This device's volume at a gain (crossfade ramps). Stays muted while sound is blocked.
  const applyGain = useCallback((p: SafePlayer, gain: number) => {
    const v = live.current.volume
    if (soundBlockedRef.current) return p.mute()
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
      loadedRef.current = null // a fresh player has nothing loaded
    }, []),
  })
  const { player } = decks
  const gainOf = decks.gain
  const applyVolume = useCallback((p: SafePlayer) => applyGain(p, p === playerRef.current ? gainOf() : 1), [applyGain, gainOf])

  const report = useCallback((state: 'playing' | 'paused') => {
    const p = playerRef.current
    const itemId = loadedRef.current
    if (!p || !itemId) return
    live.current.send('host_playback', { itemId, state, positionMs: Math.round(p.currentTime() * 1000) })
  }, [])

  // After each load: if the browser blocked sound, keep playing muted and ask for one click.
  const scheduleSoundCheck = useCallback(() => {
    if (soundTimerRef.current) clearTimeout(soundTimerRef.current)
    soundTimerRef.current = setTimeout(() => {
      const p = playerRef.current
      if (!p || !loadedRef.current || live.current.timeline.paused || soundBlockedRef.current) return
      const playing = lastStateRef.current === PlayerState.Playing
      if (!playing || (p.isMuted() && !isSilent(live.current.volume))) {
        soundBlockedRef.current = true
        setSoundBlocked(true)
        p.mute()
        p.play()
      }
    }, SOUND_CHECK_MS)
  }, [])

  useEffect(
    () => () => {
      if (soundTimerRef.current) clearTimeout(soundTimerRef.current)
    },
    [],
  )

  // One click / key press anywhere unlocks sound for the rest of the page's life.
  useEffect(() => {
    if (!soundBlocked) return
    const unlock = () => {
      const p = playerRef.current
      if (!p) return
      soundBlockedRef.current = false
      setSoundBlocked(false)
      applyVolume(p)
      p.play()
    }
    window.addEventListener('pointerdown', unlock, { once: true })
    window.addEventListener('keydown', unlock, { once: true })
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [soundBlocked, applyVolume])

  // Follow now_playing. A refresh mid-song resumes at the server's position. With crossfade on,
  // a song that is still playing hands over to the other deck and fades out (see useDecks.ts).
  const { crossfade: startCrossfade, cut } = decks
  useEffect(() => {
    if (!player) return
    if (!nowPlaying) {
      cut()
      if (loadedRef.current) player.stop()
      loadedRef.current = null
      return
    }
    if (loadedRef.current === nowPlaying.id) return
    const prevId = loadedRef.current
    const tl = live.current.timeline
    let target = player
    if (prevId && !tl.paused && !soundBlockedRef.current && lastStateRef.current === PlayerState.Playing) {
      const remaining = Number(player.raw.getDuration?.() ?? 0) - player.currentTime()
      const fade = transitionFade(live.current.crossfade, remaining, earlyPopRef.current === prevId)
      const next = fade > 0 ? startCrossfade(fade * 1000) : null
      if (next) {
        target = next
        lastStateRef.current = PlayerState.Unstarted // the outgoing deck's state no longer applies
      }
    }
    if (target === player) cut()
    loadedRef.current = nowPlaying.id
    const start = expectedPositionMs(tl) / 1000
    if (!soundBlockedRef.current) applyVolume(target)
    if (tl.paused) {
      target.cue(nowPlaying.song.videoId, start)
    } else {
      startingRef.current = true
      target.load(nowPlaying.song.videoId, start)
      scheduleSoundCheck()
    }
  }, [player, nowPlaying, applyVolume, scheduleSoundCheck, startCrossfade, cut])

  // Crossfade: ask for the next song `crossfade` seconds before this one ends (only when one is
  // waiting: with an empty queue the song plays to its end).
  useEffect(() => {
    if (!player || crossfade <= 0) return
    const id = setInterval(() => {
      const p = playerRef.current
      const itemId = loadedRef.current
      const l = live.current
      if (!p || !itemId || l.timeline.paused || l.queue.length === 0 || earlyPopRef.current === itemId) return
      if (lastStateRef.current !== PlayerState.Playing) return
      if (shouldStartNext(l.crossfade, Number(p.raw.getDuration?.() ?? 0), p.currentTime())) {
        earlyPopRef.current = itemId
        l.send('host_pop_next', { currentItemId: itemId })
      }
    }, EARLY_CHECK_MS)
    return () => clearInterval(id)
  }, [player, crossfade])

  // Follow the server's timeline when it was changed by someone else (a moderator paused/resumed,
  // anyone restarted the song). The host's own reports already match, so this doesn't loop.
  useEffect(() => {
    const p = playerRef.current
    if (!p || !nowPlaying || loadedRef.current !== nowPlaying.id) return
    const state = lastStateRef.current
    const tl = { positionMs: timeline.positionMs, receivedAt: timeline.receivedAt, paused: timeline.paused }
    if (tl.paused && (state === PlayerState.Playing || state === PlayerState.Buffering)) p.pause()
    if (!tl.paused && (state === PlayerState.Paused || state === PlayerState.Cued)) p.play()
    if (state === PlayerState.Playing || state === PlayerState.Paused) {
      const expected = expectedPositionMs(tl)
      if (Math.abs(expected - p.currentTime() * 1000) > FOLLOW_TOLERANCE_MS) p.seek(expected / 1000)
    }
  }, [timeline.positionMs, timeline.receivedAt, timeline.paused, nowPlaying])

  // Local volume (never sent anywhere). While sound is blocked we stay muted until the click.
  useEffect(() => {
    if (player && !soundBlocked) applyVolume(player)
  }, [player, volume, soundBlocked, applyVolume])

  // Start playback whenever songs are waiting and nothing plays.
  useEffect(() => {
    if (nowPlaying) {
      lastKickRef.current = null
      return
    }
    if (shouldKickOff(true, nowPlaying, queue, lastKickRef.current)) {
      lastKickRef.current = queueKey(queue)
      send('host_pop_next', { currentItemId: '' })
    }
  }, [nowPlaying, queue, send])

  // Heartbeat: keeps the shared timeline (and every guest) aligned with this player.
  useEffect(() => {
    if (!player) return
    const id = setInterval(() => {
      if (lastStateRef.current === PlayerState.Playing) report('playing')
    }, HEARTBEAT_MS)
    return () => clearInterval(id)
  }, [player, report])

  useImperativeHandle(
    ref,
    () => ({
      pause: () => playerRef.current?.pause(),
      resume: () => playerRef.current?.play(),
    }),
    [],
  )

  // Test hook for the automated e2e tests (see lib/testHooks.ts). Left out of the app's build.
  useEffect(() => {
    if (!TEST_HOOKS || !player) return
    const w = window as unknown as { __synHost?: unknown }
    w.__synHost = {
      seekNearEnd(secondsLeft = 3): number {
        const duration = Number(player.raw.getDuration?.() ?? 0)
        if (duration > secondsLeft) player.raw.seekTo?.(duration - secondsLeft, true)
        return duration
      },
      lastState: () => lastStateRef.current,
      currentTime: () => player.currentTime(),
      muted: () => player.isMuted(),
      volume: () => Number(player.raw.getVolume?.() ?? -1),
      remaining: () => Number(player.raw.getDuration?.() ?? 0) - player.currentTime(),
    }
    return () => {
      delete w.__synHost
    }
  }, [player])

  const isCurrent = decks.isCurrent

  function onStateChange(e: YouTubeEvent<number>) {
    if (!isCurrent(e)) return
    lastStateRef.current = e.data
    // YouTube re-applies its own remembered volume when a video loads: re-apply ours on every start
    // (unless sound is blocked and we're intentionally playing muted until the first click).
    if (e.data === PlayerState.Playing && playerRef.current && !soundBlockedRef.current) applyVolume(playerRef.current)
    const starting = startingRef.current
    if (e.data === PlayerState.Playing) {
      startingRef.current = false
      decks.activePlaying() // a pending crossfade starts now
    }
    switch (reactToState(e.data, starting)) {
      case 'pop_next':
        live.current.send('host_pop_next', { currentItemId: loadedRef.current ?? '' })
        break
      case 'report_playing':
        report('playing')
        break
      case 'report_paused':
        report('paused')
        break
    }
  }

  function onError(e: YouTubeEvent<number>) {
    if (!isCurrent(e) || !loadedRef.current) return
    // The host can't play it, so nobody's timeline can: the server skips it and tells the adder.
    live.current.send('song_error', { itemId: loadedRef.current, errorCode: Number(e.data) || 0 })
  }

  return (
    <>
      <div
        className="relative aspect-video w-full overflow-hidden rounded-2xl bg-black shadow-2xl shadow-black/50"
        data-testid="player"
        data-sound-blocked={soundBlocked}
        data-fading={decks.fading}
        data-crossfade={crossfade}
      >
        <DeckView view={decks.view} onStateChange={onStateChange} onError={onError} />
        {!nowPlaying && (
          <div className="absolute inset-0 flex items-center justify-center bg-surface text-2xl text-muted">{t.host.nothingPlaying}</div>
        )}
      </div>
      {soundBlocked && (
        <div
          className="fixed left-1/2 top-6 z-30 -translate-x-1/2 animate-pulse rounded-2xl bg-accent px-8 py-4 text-2xl font-bold text-white shadow-2xl"
          role="status"
          data-testid="sound-banner"
        >
          {t.host.soundBanner}
        </div>
      )}
    </>
  )
}
