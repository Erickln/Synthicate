import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import YouTube, { type YouTubeEvent } from 'react-youtube'
import { t } from '../../i18n/en'
import { PlayerState, queueKey, reactToState, shouldKickOff } from '../../lib/playback'
import { isSilent, type VolumeState } from '../../lib/prefs'
import { expectedPositionMs, type Timeline } from '../../lib/sync'
import type { SendFn } from '../../hooks/useRoomConnection'
import type { QueueItem } from '../../types/ws'
import { makeSafe, PLAYER_OPTS, type RawPlayer, type SafePlayer, iframeAlive } from '../player'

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
}

/**
 * The Host player is the party's master timeline: it starts on its own, reports its position
 * (guests' players follow it) and asks the server for the next song when one ends.
 * Browsers may block sound until the first click: then it keeps playing muted (so the timeline
 * runs) and shows a "Click anywhere for sound" banner. It never stays silently muted.
 */
export function HostPlayer({ ref, send, nowPlaying, queue, timeline, volume }: Props) {
  const [player, setPlayer] = useState<SafePlayer | null>(null)
  const playerRef = useRef<SafePlayer | null>(null)
  const [soundBlocked, setSoundBlocked] = useState(false)
  const soundBlockedRef = useRef(false)

  const loadedRef = useRef<string | null>(null)
  const lastStateRef = useRef<number | null>(null)
  const lastKickRef = useRef<string | null>(null)
  const soundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const live = useRef({ send, timeline, volume })
  useEffect(() => {
    live.current = { send, timeline, volume }
  }, [send, timeline, volume])

  const applyVolume = useCallback((p: SafePlayer) => {
    const v = live.current.volume
    p.setVolume(v.level)
    if (isSilent(v)) p.mute() // slider at 0 counts as muted (see isSilent)
    else p.unMute()
  }, [])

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

  // Follow now_playing. A refresh mid-song resumes at the server's position.
  useEffect(() => {
    if (!player) return
    if (!nowPlaying) {
      if (loadedRef.current) player.stop()
      loadedRef.current = null
      return
    }
    if (loadedRef.current === nowPlaying.id) return
    loadedRef.current = nowPlaying.id
    const tl = live.current.timeline
    const start = expectedPositionMs(tl) / 1000
    if (!soundBlockedRef.current) applyVolume(player)
    if (tl.paused) {
      player.cue(nowPlaying.song.videoId, start)
    } else {
      player.load(nowPlaying.song.videoId, start)
      scheduleSoundCheck()
    }
  }, [player, nowPlaying, applyVolume, scheduleSoundCheck])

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

  // Dev-only hook for the automated e2e test (scripts/e2e.sh). Stripped from production builds.
  useEffect(() => {
    if (!import.meta.env.DEV || !player) return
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
    }
    return () => {
      delete w.__synHost
    }
  }, [player])

  function onReady(e: YouTubeEvent) {
    const raw = e.target as unknown as RawPlayer
    if (!iframeAlive(raw)) return // stale instance from a StrictMode double mount
    const safe = makeSafe(raw)
    playerRef.current = safe
    loadedRef.current = null // a fresh player has nothing loaded
    setPlayer(safe)
  }

  const isCurrent = (e: YouTubeEvent<number>) => playerRef.current?.raw === (e.target as unknown)

  function onStateChange(e: YouTubeEvent<number>) {
    if (!isCurrent(e)) return
    lastStateRef.current = e.data
    // YouTube re-applies its own remembered volume when a video loads: re-apply ours on every start
    // (unless sound is blocked and we're intentionally playing muted until the first click).
    if (e.data === PlayerState.Playing && playerRef.current && !soundBlockedRef.current) applyVolume(playerRef.current)
    switch (reactToState(e.data)) {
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
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-black shadow-2xl shadow-black/50" data-testid="player" data-sound-blocked={soundBlocked}>
        <YouTube className="yt-fill" opts={PLAYER_OPTS} onReady={onReady} onStateChange={onStateChange} onError={onError} />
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
