import { useEffect, useState } from 'react'
import { t } from '../../i18n/en'
import { formatDuration, largeArt } from '../../lib/format'
import { timelinePosition } from '../../lib/lyrics'
import type { Timeline } from '../../lib/sync'
import type { QueueItem } from '../../types/ws'
import { SpeakerIcon } from '../icons'
import { Art } from '../ui/Art'

/**
 * Host Audio Mode, guest side: the music plays only on the host's device, so instead of a player
 * this shows what's on (big art, progress from the shared timeline) and makes it clear the sound
 * comes from the host. Nothing loads or plays here: no iframe, no media, just a 1 s clock.
 */
export function JukeboxCard({ item, timeline }: { item: QueueItem | null; timeline: Timeline }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!item || timeline.paused) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [item, timeline.paused])
  const duration = item?.song.durationSeconds ?? 0
  const posS = Math.min(duration, Math.floor(timelinePosition(timeline, now) / 1000))
  const pct = duration > 0 ? (posS / duration) * 100 : 0
  return (
    <div className="flex flex-col gap-3" data-testid="jukebox-card">
      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-2xl bg-surface ring-1 ring-white/10">
        {item ? (
          <Art src={largeArt(item.song.thumbnail)} videoId={item.song.videoId} lazy={false} className="h-full w-full object-cover opacity-90" />
        ) : (
          <p className="px-4 text-center text-muted">{t.guest.nothingPlaying}</p>
        )}
        <span
          className="absolute left-3 top-3 inline-flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-sm font-semibold text-white backdrop-blur"
          data-testid="host-audio-badge"
        >
          <SpeakerIcon className="h-4 w-4 text-accent-2" /> {t.hostAudio.badge}
        </span>
      </div>
      {item && (
        <div className="flex items-center gap-3 px-1 text-xs tabular-nums text-muted" data-testid="jukebox-progress" data-position={posS}>
          <span>{formatDuration(posS)}</span>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
            <div className="h-full rounded-full bg-accent-grad transition-[width] duration-1000 ease-linear" style={{ width: `${pct}%` }} />
          </div>
          <span>{formatDuration(duration)}</span>
        </div>
      )}
      <p className="px-1 text-sm text-muted">{t.hostAudio.remote}</p>
    </div>
  )
}
