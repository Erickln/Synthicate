import { useEffect, useRef, useState } from 'react'
import { t } from '../../i18n/en'
import { displayName } from '../../lib/format'
import { type BlockReason, songStatus } from '../../lib/guest'
import { readKey, writeKey } from '../../lib/storage'
import type { PlayedItem, QueueItem, Song } from '../../types/ws'
import { KindBadge } from '../media'
import { Art } from './Art'
import { ArtistLink, SongLink } from './SongLink'
import { Tip } from './Tip'

const clock = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/**
 * "Played (N)": the songs that already played in this party, above the queue (host and guests).
 * Collapsed by default (remembered per device); newest at the bottom, right above "Up next".
 * Each song can be added again (a normal request); the host can also play it right away.
 */
export function PlayedList({
  history,
  queue,
  nowPlaying,
  onAdd,
  onPlayNow,
  blocked = null,
  isPending,
}: {
  history: PlayedItem[]
  queue: QueueItem[]
  nowPlaying: QueueItem | null
  onAdd: (song: Song) => void
  onPlayNow?: (song: Song) => void
  /** Why this person can't add a new song now (guests: lock / limit). */
  blocked?: BlockReason
  isPending?: (key: string) => boolean
}) {
  const [open, setOpen] = useState(() => readKey('syn.played.open') === '1')
  const listRef = useRef<HTMLOListElement>(null)
  const toggle = () =>
    setOpen((o) => {
      writeKey('syn.played.open', o ? '0' : '1')
      return !o
    })
  // Keep the newest song (the bottom) in view when opening and when a song ends.
  useEffect(() => {
    const el = listRef.current
    if (open && el) el.scrollTop = el.scrollHeight
  }, [open, history.length])

  if (history.length === 0) return null
  return (
    <section className="glass shrink-0 rounded-3xl p-2" data-testid="played-list" data-open={open} data-count={history.length}>
      <Tip attach text={open ? t.played.hide : t.played.show}>
        <button onClick={toggle} aria-expanded={open} className="flex w-full items-center justify-between gap-2 rounded-2xl px-2 py-1.5 text-left hover:bg-white/5" data-testid="played-toggle">
          <span className="text-xs font-bold uppercase tracking-[0.3em] text-muted">
            {t.played.title} <span className="tabular-nums">({history.length})</span>
          </span>
          <span aria-hidden className={`text-muted transition ${open ? 'rotate-180' : ''}`}>
            ▾
          </span>
        </button>
      </Tip>
      {open && (
        <ol ref={listRef} className="mt-1 flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-1" data-testid="played-items">
          {history.map((p) => (
            <PlayedRow key={p.id} item={p} queue={queue} nowPlaying={nowPlaying} onAdd={onAdd} onPlayNow={onPlayNow} blocked={blocked} pending={isPending?.(p.song.videoId) ?? false} />
          ))}
        </ol>
      )}
    </section>
  )
}

function PlayedRow({
  item,
  queue,
  nowPlaying,
  onAdd,
  onPlayNow,
  blocked,
  pending,
}: {
  item: PlayedItem
  queue: QueueItem[]
  nowPlaying: QueueItem | null
  onAdd: (song: Song) => void
  onPlayNow?: (song: Song) => void
  blocked: BlockReason
  pending: boolean
}) {
  const status = songStatus(item.song, queue, nowPlaying)
  const who = item.isAutoplay ? t.played.autoplay : t.played.by(displayName(item.addedBy?.nickname, t.host.anonymous))
  const btn = 'rounded-xl px-2.5 py-1 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50'
  let action
  if (status.kind === 'playing') action = <span className="px-2 text-xs font-semibold text-accent-2">{t.played.playing}</span>
  else if (status.kind === 'queued') action = <span className="px-2 text-xs text-muted" data-testid="played-in-queue">{t.played.inQueue}</span>
  else
    action = (
      <Tip attach text={blocked ? t.played.blocked[blocked] : t.played.addAgainTip}>
        <button onClick={() => onAdd(item.song)} disabled={!!blocked || pending} className={`${btn} bg-white/10 text-ink hover:bg-white/15`} data-testid="played-add">
          {t.played.addAgain}
        </button>
      </Tip>
    )
  return (
    <li className="flex items-center gap-2.5 rounded-2xl bg-surface/40 p-1.5 opacity-75 transition-opacity hover:opacity-100" data-testid="played-item" data-title={item.song.title} data-video-id={item.song.videoId}>
      <Art src={item.song.thumbnail} videoId={item.song.videoId} className="h-9 w-9 shrink-0 rounded-lg object-cover" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <SongLink song={item.song} className="truncate" />
          <KindBadge song={item.song} />
        </p>
        <p className="truncate text-xs text-muted">
          <span className="tabular-nums">{clock(item.playedAt)}</span> · <ArtistLink song={item.song} /> · {who}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {action}
        {onPlayNow && status.kind !== 'playing' && (
          <Tip attach text={t.playNow.tip}>
            <button onClick={() => onPlayNow(item.song)} className={`${btn} bg-accent-grad text-white`} data-testid="played-play-now">
              {t.playNow.button}
            </button>
          </Tip>
        )}
      </div>
    </li>
  )
}
