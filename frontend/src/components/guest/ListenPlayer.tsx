import { useCallback, useEffect, useRef, useState } from 'react'
import YouTube, { type YouTubeEvent } from 'react-youtube'
import { t } from '../../i18n/en'
import { PlayerState } from '../../lib/playback'
import type { VolumeState } from '../../lib/prefs'
import { expectedPositionMs, looksLikeAd, needsSeek, SYNC_INTERVAL_MS, type ListenStatus, type Timeline } from '../../lib/sync'
import type { QueueItem } from '../../types/ws'
import { iframeAlive, makeSafe, PLAYER_OPTS, type RawPlayer, type SafePlayer } from '../player'

/** If a song hasn't started this long after loading, the browser probably blocked sound. */
const BLOCKED_AFTER_MS = 4000

/**
 * A guest's own player, following the host's timeline ("listen on this device").
 * Everything here is local: it never sends anything to the server, so a failure on this device
 * (no Premium -> ads, a blocked video, a stream error) can't affect the party. It shows a quiet
 * status line and tries again with the next song.
 */
export function ListenPlayer({ item, timeline, volume }: { item: QueueItem | null; timeline: Timeline; volume: VolumeState }) {
  const [player, setPlayer] = useState<SafePlayer | null>(null)
  const playerRef = useRef<SafePlayer | null>(null)
  const [status, setStatus] = useState<ListenStatus>('idle')
  const statusRef = useRef<ListenStatus>('idle')
  const loadedRef = useRef<string | null>(null)
  const lastStateRef = useRef<number | null>(null)
  const lastTickRef = useRef<{ actual: number; at: number } | null>(null)
  const adTicksRef = useRef(0)
  const blockedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const live = useRef({ timeline, volume })
  useEffect(() => {
    live.current = { timeline, volume }
  }, [timeline, volume])

  const setStatusBoth = useCallback((s: ListenStatus) => {
    statusRef.current = s
    setStatus(s)
  }, [])

  const applyVolume = useCallback((p: SafePlayer) => {
    const v = live.current.volume
    p.setVolume(v.level)
    if (v.muted) p.mute()
    else p.unMute()
  }, [])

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
    if (state === PlayerState.Paused || state === PlayerState.Cued) p.play()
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
      if (loadedRef.current) player.stop()
      loadedRef.current = null
      statusRef.current = 'idle' // shown status is derived from `item` below
      return
    }
    if (loadedRef.current === item.id) return
    loadedRef.current = item.id
    adTicksRef.current = 0
    lastTickRef.current = null
    const tl = live.current.timeline
    applyVolume(player)
    if (tl.paused) {
      player.cue(item.song.videoId, expectedPositionMs(tl) / 1000)
      setStatusBoth('paused')
      return
    }
    player.load(item.song.videoId, expectedPositionMs(tl) / 1000)
    setStatusBoth('loading')
    blockedTimerRef.current = setTimeout(() => {
      const st = lastStateRef.current
      if (statusRef.current === 'loading' && st !== PlayerState.Playing && st !== PlayerState.Buffering && !live.current.timeline.paused) {
        setStatusBoth('blocked')
      }
    }, BLOCKED_AFTER_MS)
  }, [player, item, applyVolume, setStatusBoth])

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

  // Dev-only hook for the automated e2e test. Stripped from production builds.
  useEffect(() => {
    if (!import.meta.env.DEV || !player) return
    const w = window as unknown as { __djGuest?: unknown }
    w.__djGuest = {
      currentTime: () => player.currentTime(),
      lastState: () => lastStateRef.current,
      status: () => statusRef.current,
      volume: () => Number(player.raw.getVolume?.() ?? -1),
      simulateError: () => {
        player.stop()
        setStatusBoth('error')
      },
    }
    return () => {
      delete w.__djGuest
    }
  }, [player, setStatusBoth])

  function onReady(e: YouTubeEvent) {
    const raw = e.target as unknown as RawPlayer
    if (!iframeAlive(raw)) return
    const safe = makeSafe(raw)
    playerRef.current = safe
    loadedRef.current = null
    setPlayer(safe)
  }

  const isCurrent = (e: YouTubeEvent<number>) => playerRef.current?.raw === (e.target as unknown)

  function onStateChange(e: YouTubeEvent<number>) {
    if (!isCurrent(e)) return
    lastStateRef.current = e.data
    const s = statusRef.current
    if (e.data === PlayerState.Playing && (s === 'loading' || s === 'blocked' || s === 'paused')) setStatusBoth('playing')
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
      <div className="relative aspect-video min-h-[200px] w-full min-w-[200px] overflow-hidden rounded-xl bg-black" data-testid="listen-player" data-status={shown}>
        <YouTube className="yt-fill" opts={PLAYER_OPTS} onReady={onReady} onStateChange={onStateChange} onError={onError} />
        {!item && <div className="absolute inset-0 flex items-center justify-center bg-surface px-4 text-center text-muted">{t.guest.nothingPlaying}</div>}
        {shown === 'blocked' && (
          <button
            onClick={startListening}
            className="absolute inset-0 flex items-center justify-center bg-black/70 text-lg font-bold text-white"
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
