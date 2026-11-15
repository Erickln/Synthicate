import { t } from '../i18n/en'
import type { VolumeState } from '../lib/prefs'
import type { Song } from '../types/ws'
import { MuteIcon, SpeakerIcon } from './icons'

/** "Song" (YouTube Music audio track) or "Video" (official music video) label. */
export function KindBadge({ song }: { song: Song }) {
  if (!song.kind) return null
  const video = song.kind === 'video'
  return (
    <span
      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${video ? 'bg-sky-500/15 text-sky-300' : 'bg-ok/15 text-ok'}`}
      data-testid="kind-badge"
      data-kind={song.kind}
    >
      {video ? t.media.video : t.media.song}
    </span>
  )
}

/** This device's volume (local only, never sent to the server). */
export function VolumeControl({ volume, onChange, className = '' }: { volume: VolumeState; onChange: (v: VolumeState) => void; className?: string }) {
  const muted = volume.muted || volume.level === 0
  return (
    <div className={`flex items-center gap-2 ${className}`} data-testid="volume-control">
      <button
        onClick={() => onChange({ ...volume, muted: !volume.muted, level: volume.level || 50 })}
        aria-label={muted ? t.media.unmute : t.media.mute}
        title={muted ? t.media.unmute : t.media.mute}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-ink"
        data-testid="mute-toggle"
      >
        {muted ? <MuteIcon className="h-5 w-5" /> : <SpeakerIcon className="h-5 w-5" />}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        value={volume.muted ? 0 : volume.level}
        onChange={(e) => onChange({ level: Number(e.target.value), muted: false })}
        aria-label={t.media.volume}
        className="h-2 w-full min-w-24 cursor-pointer accent-accent"
        data-testid="volume-slider"
      />
    </div>
  )
}
