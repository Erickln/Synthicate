import { t } from '../../i18n/en'
import { displayName } from '../../lib/format'
import type { QueueItem } from '../../types/ws'
import { PinIcon, StarIcon, VoteIcon } from '../icons'
import { KindBadge } from '../media'

/** "Host pick" / "Pinned by host" badges (shared by the guest queue and now-playing card). */
export function HostBadges({ item }: { item: QueueItem }) {
  if (!item.byHost && !item.pinned) return null
  return (
    <span className="mt-0.5 flex flex-wrap gap-1.5">
      {item.pinned && (
        <span className="inline-flex items-center gap-1 rounded bg-warn/15 px-1.5 py-0.5 text-xs font-semibold text-warn" data-testid="badge-pinned">
          <PinIcon className="h-3 w-3" />
          {t.guest.pinnedByHost}
        </span>
      )}
      {item.byHost && (
        <span className="inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 text-xs font-semibold text-accent-2" data-testid="badge-host-pick">
          <StarIcon className="h-3 w-3" />
          {t.guest.hostPick}
        </span>
      )}
    </span>
  )
}

export function QueueList({
  queue,
  synced,
  isPending,
  onToggleVote,
}: {
  queue: QueueItem[]
  synced: boolean
  isPending: (key: string) => boolean
  onToggleVote: (item: QueueItem) => void
}) {
  return (
    <section className="flex flex-col gap-2" data-testid="guest-queue">
      <h2 className="px-1 text-xs font-semibold uppercase tracking-[0.25em] text-muted">{t.guest.upNext}</h2>
      {synced && queue.length === 0 && <p className="px-1 py-8 text-center text-muted">{t.guest.emptyQueue}</p>}
      <ol className="flex flex-col gap-2">
        {queue.map((item, i) => (
          <li
            key={item.id}
            className={`flex items-center gap-3 rounded-xl p-2.5 ${item.addedByMe ? 'bg-accent/10 ring-1 ring-accent/30' : 'bg-surface'}`}
            data-testid="guest-queue-item"
            data-title={item.song.title}
            data-votes={item.votes}
            data-voted={item.votedByMe}
            data-mine={item.addedByMe}
            data-pinned={item.pinned}
            data-by-host={item.byHost}
          >
            <span className="w-5 shrink-0 text-right text-sm text-muted">{i + 1}</span>
            {item.song.thumbnail ? (
              <img src={item.song.thumbnail} alt="" className="h-12 w-12 shrink-0 rounded-md object-cover" loading="lazy" />
            ) : (
              <div className="h-12 w-12 shrink-0 rounded-md bg-surface-2" />
            )}
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 truncate font-semibold">
                <span className="truncate">{item.song.title}</span>
                <KindBadge song={item.song} />
              </p>
              <p className="truncate text-sm text-muted">
                {item.song.artist} ·{' '}
                {item.isAutoplay ? (
                  <span className="rounded bg-line px-1.5 py-0.5 text-xs uppercase tracking-wide">{t.guest.autoplay}</span>
                ) : item.addedByMe ? (
                  <span className="font-medium text-accent-2">{t.guest.you}</span>
                ) : (
                  displayName(item.addedBy?.nickname, t.guest.aGuest)
                )}
              </p>
              <HostBadges item={item} />
            </div>
            <button
              onClick={() => onToggleVote(item)}
              disabled={isPending(item.id)}
              aria-pressed={item.votedByMe}
              aria-label={`${item.votedByMe ? t.guest.unvote : t.guest.vote} (${t.guest.votes(item.votes)})`}
              data-testid="vote-button"
              className={`flex min-h-12 min-w-14 shrink-0 flex-col items-center justify-center rounded-xl px-2 text-sm font-bold transition disabled:opacity-60 ${
                item.votedByMe ? 'bg-accent text-white' : 'bg-surface-2 text-ink hover:bg-line'
              }`}
            >
              <VoteIcon className="h-5 w-5" />
              {item.votes}
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}
