import type { CSSProperties, ReactNode, Ref } from 'react'
import { t } from '../../i18n/en'
import { displayName, voteState } from '../../lib/format'
import type { QueueItem } from '../../types/ws'
import { ListIcon, LockIcon, PinIcon, RadioIcon, StarIcon, VoteIcon } from '../icons'
import { KindBadge } from '../media'

/** Pinned / Host pick / Playlist badges (queue rows and the hero). */
export function ItemBadges({ item }: { item: QueueItem }) {
  if (!item.byHost && !item.pinned && !item.imported) return null
  return (
    <span className="mt-1 flex flex-wrap gap-1.5">
      {item.pinned && (
        <Chip className="bg-warn/15 text-warn" testid="badge-pinned">
          <PinIcon className="h-3 w-3" />
          {t.guest.pinnedByHost}
        </Chip>
      )}
      {item.imported ? (
        <Chip className="bg-accent-3/20 text-violet-300" testid="badge-playlist">
          <ListIcon className="h-3 w-3" />
          {t.queue.playlist}
        </Chip>
      ) : (
        item.byHost && (
          <Chip className="bg-accent/15 text-accent-2" testid="badge-host-pick">
            <StarIcon className="h-3 w-3" />
            {t.guest.hostPick}
          </Chip>
        )
      )}
    </span>
  )
}

function Chip({ className, testid, children }: { className: string; testid: string; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${className}`} data-testid={testid}>
      {children}
    </span>
  )
}

/** Who queued it: "Autoplay" (with the radio icon), "You", or the nickname. */
export function AddedByLabel({ item }: { item: QueueItem }) {
  if (item.isAutoplay)
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted" data-testid="badge-autoplay">
        <RadioIcon className="h-3 w-3" />
        {t.guest.autoplay}
      </span>
    )
  if (item.addedByMe) return <span className="font-medium text-accent-2">{t.guest.you}</span>
  return <>{displayName(item.addedBy?.nickname, t.guest.aGuest)}</>
}

/**
 * The big upvote button. Locked (disabled, with a padlock) for whoever imported the song;
 * `onVote` undefined renders a read-only count (the host's clean stream view).
 */
export function VoteButton({ item, onVote, pending = false }: { item: QueueItem; onVote?: () => void; pending?: boolean }) {
  const state = voteState(item)
  if (!onVote)
    return (
      <span className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl bg-surface-2 text-sm font-bold text-ink" data-testid="vote-count">
        <VoteIcon className="h-5 w-5 text-accent-2" />
        {item.votes}
      </span>
    )
  const locked = state === 'locked'
  const label = locked ? t.queue.importLocked : `${state === 'voted' ? t.guest.unvote : t.guest.vote} (${t.guest.votes(item.votes)})`
  return (
    <button
      onClick={onVote}
      disabled={pending || locked}
      aria-pressed={state === 'voted'}
      aria-label={label}
      title={label}
      data-testid="vote-button"
      data-locked={locked}
      className={`flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl text-base font-bold transition active:scale-95 disabled:cursor-not-allowed ${
        state === 'voted'
          ? 'bg-accent-grad text-white shadow-lg shadow-accent/30'
          : locked
            ? 'bg-surface-2 text-muted/70'
            : 'bg-surface-2 text-ink hover:bg-white/15'
      } ${pending ? 'opacity-60' : ''}`}
    >
      {locked ? <LockIcon className="h-5 w-5" /> : <VoteIcon className="h-6 w-6" />}
      {item.votes}
    </button>
  )
}

/**
 * One queue row (host and guest). Autoplay rows are dimmed until someone votes for them, so
 * real requests stand out; `leading` holds the drag handle, `actions` the host/mod buttons.
 */
export function QueueRow({
  item,
  index,
  testid,
  vote,
  leading,
  actions,
  trailing,
  rowRef,
  style,
  dragging = false,
}: {
  item: QueueItem
  index: number
  testid: string
  vote: ReactNode
  leading?: ReactNode
  actions?: ReactNode
  trailing?: ReactNode
  rowRef?: Ref<HTMLLIElement>
  style?: CSSProperties
  dragging?: boolean
}) {
  const dim = item.isAutoplay && item.votes === 0 && !dragging
  const ring = dragging
    ? 'bg-white/15 shadow-2xl ring-1 ring-white/20'
    : item.pinned
      ? 'ring-1 ring-warn/40'
      : item.addedByMe
        ? 'ring-1 ring-accent/40'
        : ''
  return (
    <li
      ref={rowRef}
      style={style}
      className={`group relative flex items-center gap-2.5 rounded-2xl p-2.5 transition-opacity ${item.isAutoplay ? 'bg-surface/50' : 'bg-surface'} ${ring} ${dim ? 'opacity-55 hover:opacity-100' : ''} ${dragging ? 'z-10' : ''}`}
      data-testid={testid}
      data-title={item.song.title}
      data-votes={item.votes}
      data-voted={item.votedByMe}
      data-mine={item.addedByMe}
      data-pinned={item.pinned}
      data-autoplay={item.isAutoplay}
      data-by-host={item.byHost}
      data-imported={item.imported}
      data-can-vote={item.canVote}
      data-dim={dim}
    >
      {leading}
      <span className="w-5 shrink-0 text-right text-sm font-semibold tabular-nums text-muted">{index + 1}</span>
      <div className="relative shrink-0">
        {item.song.thumbnail ? (
          <img src={item.song.thumbnail} alt="" className="h-12 w-12 rounded-xl object-cover" loading="lazy" draggable={false} />
        ) : (
          <div className="h-12 w-12 rounded-xl bg-surface-2" />
        )}
        {item.isAutoplay && (
          <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-bg text-muted ring-1 ring-line" title={t.guest.autoplay}>
            <RadioIcon className="h-3 w-3" />
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-semibold">
          <span className="truncate">{item.song.title}</span>
          <KindBadge song={item.song} />
        </p>
        <p className="flex min-w-0 items-center gap-1.5 truncate text-sm text-muted">
          <span className="truncate">{item.song.artist}</span>
          <span aria-hidden>·</span>
          <AddedByLabel item={item} />
        </p>
        <ItemBadges item={item} />
        {actions}
      </div>
      {trailing}
      {vote}
    </li>
  )
}
