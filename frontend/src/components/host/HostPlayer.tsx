import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import YouTube, { type YouTubeEvent } from 'react-youtube'
import { t } from '../../i18n/en'
import {
  decideLoad,
  PlayerState,
  queueKey,
  reactToState,
  RESUME_CHECK_MS,
  resumeSucceeded,
  shouldKickOff,
  type Loaded,
} from '../../lib/playback'
import type { SendFn } from '../../hooks/useRoomConnection'
import type { QueueItem } from '../../types/ws'

/** The subset of the raw YT.Player API we use (react-youtube's event.target). */
interface RawPlayer {
  loadVideoById(videoId: string): void
  cueVideoById(videoId: string): void
  playVideo(): void
  pauseVideo(): void
  stopVideo(): void
  unMute(): void
  isMuted(): unknown
  getIframe?(): HTMLIFrameElement | null
  getDuration?(): number
  seekTo?(seconds: number, allowSeekAhead: boolean): void
}

/**
 * Wraps the raw player so a YouTube API exception (e.g. calling into a player whose iframe was
 * already destroyed) can never crash React: the stream must never go blank.
 */
interface SafePlayer {
  raw: RawPlayer
  load(videoId: string): void
  cue(videoId: string): void
  play(): void
  pause(): void
  stop(): void
  unMute(): void
  isMuted(): boolean
}

function iframeAlive(raw: RawPlayer): boolean {
  try {
    const f = raw.getIframe?.()
    return !f || f.isConnected
  } catch {
    return false
  }
}

function makeSafe(raw: RawPlayer): SafePlayer {
  const call = (what: string, fn: () => void) => {
    try {
      if (iframeAlive(raw)) fn()
    } catch (err) {
      console.warn(`player.${what} failed`, err)
    }
  }
  return {
    raw,
    load: (id) => call('load', () => raw.loadVideoById(id)),
    cue: (id) => call('cue', () => raw.cueVideoById(id)),
    play: () => call('play', () => raw.playVideo()),
    pause: () => call('pause', () => raw.pauseVideo()),
    stop: () => call('stop', () => raw.stopVideo()),
    unMute: () => call('unMute', () => raw.unMute()),
    isMuted: () => {
      try {
        return raw.isMuted() === true
      } catch {
        return false
      }
    },
  }
}

export interface HostPlayerHandle {
  pause(): void
  resume(): void
}

// Stable object: react-youtube recreates the player when opts change.
// host: www.youtube.com (never youtube-nocookie) so the Host's Premium session applies.
const PLAYER_OPTS = {
  host: 'https://www.youtube.com',
  width: '100%',
  height: '100%',
  playerVars: {
    autoplay: 0 as const,
    playsinline: 1 as const,
    rel: 0 as const,
    origin: typeof window === 'undefined' ? undefined : window.location.origin,
  },
}

interface Props {
  ref?: Ref<HostPlayerHandle>
  send: SendFn
  nowPlaying: QueueItem | null
  queue: QueueItem[]
  serverPaused: boolean
  /** From the store: was a song already playing when this page connected? (null = not known yet) */
  snapshotHadSong: boolean | null
}

export function HostPlayer({ ref, send, nowPlaying, queue, serverPaused, snapshotHadSong }: Props) {
  // The live player instance. React StrictMode (dev) mounts react-youtube twice, so a ready event
  // can come from an already-destroyed player; only a player with a connected iframe is accepted.
  const [player, setPlayer] = useState<SafePlayer | null>(null)
  const playerRef = useRef<SafePlayer | null>(null)
  const [started, setStarted] = useState(false)
  // Refreshed mid-song: the overlay says "Tap to resume" instead of "Start party".
  const resumeMode = !started && snapshotHadSong === true

  const loadedRef = useRef<Loaded | null>(null)
  const pauseRequestedRef = useRef(false)
  const lastStateRef = useRef<number | null>(null)
  const lastKickRef = useRef<string | null>(null)
  const autoResumeTriedRef = useRef(false)
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Latest values for the player event callbacks.
  const live = useRef({ started, serverPaused, send })
  useEffect(() => {
    live.current = { started, serverPaused, send }
  }, [started, serverPaused, send])

  useEffect(
    () => () => {
      if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current)
    },
    [],
  )

  // Dev-only hook for the automated e2e test (scripts/e2e.sh): jump near the end of the current
  // video to exercise the real ENDED -> host_pop_next path. Stripped from production builds.
  useEffect(() => {
    if (!import.meta.env.DEV || !player) return
    const w = window as unknown as { __djHost?: unknown }
    w.__djHost = {
      seekNearEnd(secondsLeft = 3): number {
        const duration = Number(player.raw.getDuration?.() ?? 0)
        if (duration > secondsLeft) player.raw.seekTo?.(duration - secondsLeft, true)
        return duration
      },
      lastState: () => lastStateRef.current,
    }
    return () => {
      delete w.__djHost
    }
  }, [player])

  // 1. After a refresh mid-song: try to resume without a click; if it isn't really playing with
  //    sound within RESUME_CHECK_MS, keep the "Tap to resume" overlay (never continue muted).
  //    The verdict timer lives in a ref so later now_playing updates can't cancel it.
  useEffect(() => {
    if (!player || snapshotHadSong === null || autoResumeTriedRef.current) return
    autoResumeTriedRef.current = true
    if (!snapshotHadSong || !nowPlaying) return
    player.unMute()
    player.load(nowPlaying.song.videoId)
    loadedRef.current = { id: nowPlaying.id, mode: 'loaded' }
    resumeTimerRef.current = setTimeout(() => {
      resumeTimerRef.current = null
      if (live.current.started) return // the host clicked meanwhile
      const p = playerRef.current
      if (p && resumeSucceeded(lastStateRef.current, p.isMuted())) {
        setStarted(true)
      } else {
        pauseRequestedRef.current = true
        p?.pause()
        if (loadedRef.current) loadedRef.current = { ...loadedRef.current, mode: 'cued' }
      }
    }, RESUME_CHECK_MS)
  }, [player, snapshotHadSong, nowPlaying])

  // 2. Follow now_playing. Re-running for the same item is a no-op (decideLoad compares ids).
  useEffect(() => {
    if (!player) return
    const act = decideLoad(nowPlaying, loadedRef.current, started)
    switch (act.kind) {
      case 'load':
        player.load(act.videoId)
        loadedRef.current = { id: act.itemId, mode: 'loaded' }
        break
      case 'cue':
        player.cue(act.videoId)
        loadedRef.current = { id: act.itemId, mode: 'cued' }
        break
      case 'play':
        player.play()
        loadedRef.current = loadedRef.current && { ...loadedRef.current, mode: 'loaded' }
        break
      case 'stop':
        player.stop()
        loadedRef.current = null
        break
    }
  }, [player, started, nowPlaying])

  // 3. Kick off playback when songs are waiting and nothing plays.
  useEffect(() => {
    if (nowPlaying) {
      lastKickRef.current = null
      return
    }
    if (shouldKickOff(started, nowPlaying, queue, lastKickRef.current)) {
      lastKickRef.current = queueKey(queue)
      send('host_pop_next', { currentItemId: '' })
    }
  }, [started, nowPlaying, queue, send])

  useImperativeHandle(
    ref,
    () => ({
      pause() {
        pauseRequestedRef.current = true
        playerRef.current?.pause()
        send('host_pause', {})
      },
      resume() {
        playerRef.current?.play()
        send('host_resume', {})
      },
    }),
    [send],
  )

  // Runs inside the click: this user gesture is what unlocks audio for the rest of the page.
  function start() {
    const p = playerRef.current
    if (!p) return
    p.unMute()
    if (nowPlaying) {
      if (loadedRef.current?.id === nowPlaying.id) p.play()
      else p.load(nowPlaying.song.videoId)
      loadedRef.current = { id: nowPlaying.id, mode: 'loaded' }
    }
    setStarted(true)
  }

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
    const state = e.data
    lastStateRef.current = state
    const { started, serverPaused, send } = live.current
    const pauseRequested = pauseRequestedRef.current
    if (state === PlayerState.Paused && pauseRequested) pauseRequestedRef.current = false
    switch (reactToState(state, { started, pauseRequested, serverPaused })) {
      case 'pop_next':
        send('host_pop_next', { currentItemId: loadedRef.current?.id ?? '' })
        break
      case 'report_pause':
        send('host_pause', {})
        break
      case 'report_resume':
        send('host_resume', {})
        break
    }
  }

  function onError(e: YouTubeEvent<number>) {
    if (!isCurrent(e)) return
    const loaded = loadedRef.current
    if (!loaded) return
    // Any code (2/5/100/101/150/153) means unplayable here: the server skips it and tells the adder.
    live.current.send('song_error', { itemId: loaded.id, errorCode: Number(e.data) || 0 })
  }

  return (
    <>
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-black" data-testid="player" data-started={started}>
        <YouTube className="yt-fill" opts={PLAYER_OPTS} onReady={onReady} onStateChange={onStateChange} onError={onError} />
        {!nowPlaying && (
          <div className="absolute inset-0 flex items-center justify-center bg-surface text-2xl text-muted">
            {t.host.nothingPlaying}
          </div>
        )}
      </div>

      {!started && (
        <div className="fixed inset-0 z-30 flex flex-col items-center justify-center gap-6 bg-bg/95 p-8 text-center" data-testid="start-overlay">
          <h1 className="text-5xl font-bold">{resumeMode ? t.host.resumeTitle : t.host.startTitle}</h1>
          <button
            onClick={start}
            disabled={!player}
            data-testid="start-party"
            className="rounded-2xl bg-accent px-12 py-6 text-3xl font-bold text-white shadow-xl transition hover:bg-accent-2 disabled:opacity-40"
          >
            {resumeMode ? t.host.resumeButton : t.host.startButton}
          </button>
          <p className="max-w-lg text-lg text-muted">{t.host.startHint}</p>
        </div>
      )}
    </>
  )
}
