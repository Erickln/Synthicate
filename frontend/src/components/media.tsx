import { useEffect, useRef } from 'react'
import { t } from '../i18n/en'
import type { VolumeState } from '../lib/prefs'
import { CROSSFADE_MAX } from '../lib/crossfade'
import { stepVolume, wheelPixels, wheelVolume } from '../lib/volume'
import type { Song } from '../types/ws'
import { MinusIcon, MuteIcon, PlusBoldIcon, SpeakerIcon } from './icons'
import { Tip } from './ui/Tip'

/** "Song" (YouTube Music audio track) or "Video" (official music video) label. */
export function KindBadge({ song }: { song: Song }) {
  if (!song.kind) return null
  const video = song.kind === 'video'
  return (
    <Tip text={video ? t.tips.video : t.tips.song}>
      <span
        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${video ? 'bg-sky-500/15 text-sky-300' : 'bg-ok/15 text-ok'}`}
        data-testid="kind-badge"
        data-kind={song.kind}
      >
        {video ? t.media.video : t.media.song}
      </span>
    </Tip>
  )
}

/**
 * This device's volume (local only, never sent to the server). `large` is the hero's big control:
 * mute, − / + buttons (5 steps), a wide slider and the level number.
 */
export function VolumeControl({
  volume,
  onChange,
  className = '',
  large = false,
}: {
  volume: VolumeState
  onChange: (v: VolumeState) => void
  className?: string
  large?: boolean
}) {
  const muted = volume.muted || volume.level === 0
  const shown = volume.muted ? 0 : volume.level
  const boxRef = useRef<HTMLDivElement>(null)
  const live = useRef({ volume, onChange, carry: 0 })
  useEffect(() => {
    live.current.volume = volume
    live.current.onChange = onChange
  }, [volume, onChange])

  // Mouse wheel over the control turns the volume up/down (and doesn't scroll the page). React's
  // onWheel is passive, so preventDefault needs a native listener.
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      e.preventDefault()
      const l = live.current
      const r = wheelVolume(l.volume, wheelPixels(e.deltaY, e.deltaMode), l.carry)
      l.carry = r.carry
      if (r.volume !== l.volume) {
        l.volume = r.volume
        l.onChange(r.volume)
      }
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [])
  const stepBtn = 'flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-surface-2 text-ink transition hover:bg-white/15 active:scale-95 disabled:opacity-40'
  return (
    <div ref={boxRef} className={`flex items-center ${large ? 'gap-2' : 'gap-3'} ${className}`} data-testid="volume-control">
      <button
        onClick={() => onChange({ ...volume, muted: !volume.muted, level: volume.level || 50 })}
        aria-label={muted ? t.media.unmute : t.media.mute}
        title={muted ? t.media.unmute : t.media.mute}
        className={`flex shrink-0 items-center justify-center rounded-2xl transition ${
          large ? 'h-12 w-12 bg-surface-2 text-ink hover:bg-white/15' : 'h-11 w-11 text-muted hover:bg-surface-2 hover:text-ink'
        } ${muted ? 'text-accent-2' : ''}`}
        data-testid="mute-toggle"
      >
        {muted ? <MuteIcon className={large ? 'h-6 w-6' : 'h-5 w-5'} /> : <SpeakerIcon className={large ? 'h-6 w-6' : 'h-5 w-5'} />}
      </button>
      {large && (
        <button onClick={() => onChange(stepVolume(volume, -1))} disabled={shown <= 0} aria-label={t.media.down} title={t.media.down} className={stepBtn} data-testid="volume-down">
          <MinusIcon className="h-5 w-5" />
        </button>
      )}
      <input
        type="range"
        min={0}
        max={100}
        value={shown}
        onChange={(e) => onChange({ level: Number(e.target.value), muted: false })}
        aria-label={t.media.volume}
        title={t.media.wheelHint}
        className={`w-full min-w-24 cursor-pointer ${large ? 'range-xl' : 'range-lg'}`}
        style={{ '--fill': `${shown}%` } as React.CSSProperties}
        data-testid="volume-slider"
      />
      {large && (
        <button onClick={() => onChange(stepVolume(volume, 1))} disabled={shown >= 100} aria-label={t.media.up} title={t.media.up} className={stepBtn} data-testid="volume-up">
          <PlusBoldIcon className="h-5 w-5" />
        </button>
      )}
      {large && (
        <span className="w-12 shrink-0 text-right text-xl font-black tabular-nums text-ink" data-testid="volume-value">
          {shown}
        </span>
      )}
    </div>
  )
}

/**
 * This device's crossfade as a slider: all the way left is Off (the default), then 1–12 seconds.
 * A slim row under the volume, so the volume slider keeps its width.
 */
export function CrossfadeControl({ seconds, onChange, tip }: { seconds: number; onChange: (s: number) => void; tip: string }) {
  const on = seconds > 0
  return (
    <Tip attach text={tip}>
      <div className="flex w-full items-center gap-3 px-1" data-testid="crossfade-control" data-seconds={seconds}>
        <span className={`flex shrink-0 items-center gap-2 text-sm font-semibold ${on ? 'text-ink' : 'text-muted'}`}>
          <span aria-hidden className="text-base leading-none">⇄</span>
          {t.media.crossfade}
        </span>
        <input
          type="range"
          min={0}
          max={CROSSFADE_MAX}
          step={1}
          value={seconds}
          onChange={(e) => onChange(Number(e.target.value))}
          aria-label={t.media.crossfade}
          aria-valuetext={on ? t.media.crossfadeSeconds(seconds) : t.media.crossfadeOff}
          className="range-lg min-w-16 flex-1 cursor-pointer"
          style={{ '--fill': `${(seconds / CROSSFADE_MAX) * 100}%` } as React.CSSProperties}
          data-testid="crossfade-slider"
        />
        <span className={`w-10 shrink-0 text-right text-sm font-bold tabular-nums ${on ? 'text-ink' : 'text-muted'}`} data-testid="crossfade-value">
          {on ? t.media.crossfadeSeconds(seconds) : t.media.crossfadeOff}
        </span>
      </div>
    </Tip>
  )
}
