import { t } from '../../i18n/en'
import type { SendFn } from '../../hooks/useRoomConnection'
import { SONG_LIMITS, type QueueItem } from '../../types/ws'
import { LockIcon, PauseIcon, PlayIcon, SkipIcon, UnlockIcon } from '../icons'

/** Moderator controls on the guest page: everything a moderator may do except host-only actions. */
export function ModeratorPanel({
  send,
  nowPlaying,
  paused,
  locked,
  songLimit,
}: {
  send: SendFn
  nowPlaying: QueueItem | null
  paused: boolean
  locked: boolean
  songLimit: number
}) {
  const btn = 'inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-surface-2 px-3.5 text-sm font-semibold hover:bg-line disabled:opacity-40'
  const current = nowPlaying?.id ?? ''
  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-warn/10 p-3 ring-1 ring-warn/30" data-testid="moderator-panel">
      <h2 className="px-1 text-xs font-semibold uppercase tracking-[0.25em] text-warn">{t.guest.modPanel}</h2>
      <div className="flex flex-wrap gap-2">
        <button className={btn} disabled={!nowPlaying} onClick={() => send('host_skip', { currentItemId: current })} data-testid="mod-skip">
          <SkipIcon className="h-4 w-4" /> {t.host.controls.skip}
        </button>
        <button
          className={btn}
          disabled={!nowPlaying}
          onClick={() => send(paused ? 'host_resume' : 'host_pause', {})}
          data-testid="mod-pause"
        >
          {paused ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />} {paused ? t.host.controls.resume : t.host.controls.pause}
        </button>
        <button className={btn} disabled={!nowPlaying} onClick={() => send('host_restart_song', { currentItemId: current })} data-testid="mod-restart">
          ↺ {t.host.controls.restart}
        </button>
        <button className={btn} onClick={() => send('host_lock_queue', { locked: !locked })} data-testid="mod-lock">
          {locked ? <UnlockIcon className="h-4 w-4" /> : <LockIcon className="h-4 w-4" />} {locked ? t.host.controls.unlock : t.host.controls.lock}
        </button>
        <label className="flex min-h-11 items-center gap-2 rounded-xl bg-surface-2 px-3 text-sm font-semibold">
          {t.host.controls.songLimit}
          <select
            value={songLimit}
            onChange={(e) => send('host_set_song_limit', { limit: Number(e.target.value) })}
            className="rounded-lg bg-line px-2 py-1 font-bold"
            data-testid="mod-song-limit"
          >
            {SONG_LIMITS.map((n) => (
              <option key={n} value={n}>
                {n === 0 ? t.host.controls.unlimited : n}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  )
}
