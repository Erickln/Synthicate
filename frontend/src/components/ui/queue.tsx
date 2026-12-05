import type { CSSProperties, ReactNode, Ref } from 'react'
import { t } from '../../i18n/en'
import { displayName } from '../../lib/format'
import type { QueueItem } from '../../types/ws'
import { CloseIcon, ListIcon, PinIcon, RadioIcon, StarIcon, ThumbDownIcon, VoteIcon } from '../icons'
import { KindBadge } from '../media'
import { ArtistLink, SongLink } from './SongLink'
import { Art } from './Art'
import { Tip } from './Tip'

/** Pinned / Host pick / Playlist badges (queue rows and the hero). */
export function ItemBadges({ item }: { item: QueueItem }) {
  if (!item.byHost && !item.pinned && !item.imported) return null
  return (
    <span className="mt-1 flex flex-wrap gap-1.5">
      {item.pinned && (
        <Chip className="bg-warn/15 text-warn" testid="badge-pinned" tip={t.tips.pinned}>
          <PinIcon className="h-3 w-3" />
          {t.guest.pinnedByHost}
        </Chip>
      )}
      {item.imported ? (
        <Chip className="bg-accent-3/20 text-violet-300" testid="badge-playlist" tip={t.tips.playlist}>
          <ListIcon className="h-3 w-3" />
          {t.queue.playlist}
        </Chip>
      ) : (
        item.byHost && (
          <Chip className="bg-accent/15 text-accent-2" testid="badge-host-pick" tip={t.tips.hostPick}>
            <StarIcon className="h-3 w-3" />
            {t.guest.hostPick}
          </Chip>
        )
      )}
    </span>
  )
}

function Chip({ className, testid, tip, children }: { className: string; testid: string; tip: string; children: ReactNode }) {
  return (
    <Tip text={tip}>
      <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${className}`} data-testid={testid}>
        {children}
      </span>
    </Tip>
  )
}

/** Who queued it: "Autoplay" (with the radio icon), "You", or the nickname. */
export function AddedByLabel({ item }: { item: QueueItem }) {
  if (item.isAutoplay)
    return (
      <Tip text={t.tips.autoplay}>
        <span className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted" data-testid="badge-autoplay">
          <RadioIcon className="h-3 w-3" />
          {t.guest.autoplay}
        </span>
      </Tip>
    )
  if (item.addedByMe) return <span className="font-medium text-accent-2">{t.guest.you}</span>
  return <>{displayName(item.addedBy?.nickname, t.guest.aGuest)}</>
}

/**
 * The big upvote button; `onVote` undefined renders a read-only count (the host's clean stream).
 */
export function VoteButton({ item, onVote, pending = false }: { item: QueueItem; onVote?: () => void; pending?: boolean }) {
  if (!onVote)
    return (
      <span className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl bg-surface-2 text-sm font-bold text-ink" data-testid="vote-count">
        <VoteIcon className="h-5 w-5 text-accent-2" />
        {item.votes}
      </span>
    )
  const label = `${item.votedByMe ? t.guest.unvote : t.guest.vote} (${t.guest.votes(item.votes)})`
  return (
    <button
      onClick={onVote}
      disabled={pending}
      aria-pressed={item.votedByMe}
      aria-label={label}
      title={label}
      data-testid="vote-button"
      className={`flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-2xl text-base font-bold transition active:scale-95 disabled:cursor-not-allowed ${
        item.votedByMe ? 'bg-accent-grad text-white shadow-lg shadow-accent/30' : 'bg-surface-2 text-ink hover:bg-white/15'
      } ${pending ? 'opacity-60' : ''}`}
    >
      <VoteIcon className="h-6 w-6" />
      {item.votes}
    </button>
  )
}

const chip = 'inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-60'

/** Vote to remove a song (Phase 20). Without `onToggle` it's a read-only "Remove n/needed" tag, shown once someone voted. */
export function VoteOffButton({ item, onToggle, pending = false }: { item: QueueItem; onToggle?: () => void; pending?: boolean }) {
  const count = t.guest.voteOffCount(item.removeVotes, item.removeNeeded)
  if (!onToggle)
    return item.removeVotes > 0 ? (
      <span className={`${chip} bg-danger/15 text-danger`} data-testid="vote-off-count">
        <ThumbDownIcon className="h-3.5 w-3.5" />
        {count}
      </span>
    ) : null
  return (
    <Tip attach text={t.guest.voteOffTip(item.removeNeeded)}>
      <button
        onClick={onToggle}
        disabled={pending}
        aria-pressed={item.removeVotedByMe}
        aria-label={t.guest.voteOffLabel(item.removeVotes, item.removeNeeded, item.removeVotedByMe)}
        data-testid="vote-off"
        data-remove-votes={item.removeVotes}
        data-remove-needed={item.removeNeeded}
        className={`${chip} ${item.removeVotedByMe ? 'bg-danger text-white' : 'bg-white/10 text-muted hover:bg-white/15 hover:text-ink'}`}
      >
        <ThumbDownIcon className="h-3.5 w-3.5" filled={item.removeVotedByMe} />
        {item.removeVotes > 0 ? count : t.guest.voteOff}
      </button>
    </Tip>
  )
}

/** The adder takes their own song back (while nobody else voted for it). */
export function RemoveMineButton({ onRemove, pending = false }: { onRemove: () => void; pending?: boolean }) {
  return (
    <Tip attach text={t.guest.removeMineTip}>
      <button onClick={onRemove} disabled={pending} className={`${chip} bg-white/10 text-muted hover:bg-white/15 hover:text-ink`} data-testid="remove-mine">
        <CloseIcon className="h-3.5 w-3.5" />
        {t.guest.removeMine}
      </button>
    </Tip>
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
      data-dim={dim}
      data-item-id={item.id}
    >
      {leading}
      <span className="w-5 shrink-0 text-right text-sm font-semibold tabular-nums text-muted">{index + 1}</span>
      <div className="relative shrink-0">
        <Art src={item.song.thumbnail} videoId={item.song.videoId} className="h-12 w-12 rounded-xl object-cover" draggable={false} />
        {item.isAutoplay && (
          <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-bg text-muted ring-1 ring-line" title={t.guest.autoplay}>
            <RadioIcon className="h-3 w-3" />
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-semibold">
          <SongLink song={item.song} className="truncate" />
          <KindBadge song={item.song} />
        </p>
        <p className="flex min-w-0 items-center gap-1.5 truncate text-sm text-muted">
          <ArtistLink song={item.song} className="truncate" />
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
