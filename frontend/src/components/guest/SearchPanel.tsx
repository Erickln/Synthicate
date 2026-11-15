import { t } from '../../i18n/en'
import { formatDuration } from '../../lib/format'
import { addBlockReason, songStatus, type BlockReason } from '../../lib/guest'
import type { SearchResult } from '../../hooks/useSongSearch'
import type { QueueItem, Song } from '../../types/ws'
import { CheckIcon, CloseIcon, LockIcon, PlusIcon, SearchIcon, VoteIcon } from '../icons'
import { KindBadge } from '../media'

export function SearchBar({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <div className="relative">
      <SearchIcon className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
      <input
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t.guest.searchPlaceholder}
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        data-testid="search-input"
        className="glass w-full rounded-2xl py-3.5 pl-12 pr-12 text-base outline-none placeholder:text-muted focus:ring-2 focus:ring-accent [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          onClick={() => onChange('')}
          aria-label={t.guest.clearSearch}
          data-testid="search-clear"
          className="absolute right-1.5 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-muted hover:text-ink"
        >
          <CloseIcon className="h-5 w-5" />
        </button>
      )}
    </div>
  )
}

interface ResultsProps {
  search: SearchResult
  queue: QueueItem[]
  nowPlaying: QueueItem | null
  locked: boolean
  pending: number
  /** Host's per-guest limit; 0 = unlimited. The host's own drawer passes 0. */
  songLimit: number
  /** False when the host turned music videos off: video results are shown but can't be added. */
  acceptVideos?: boolean
  isPending: (key: string) => boolean
  onAdd: (song: Song) => void
  onToggleVote: (item: QueueItem) => void
}

export function SearchResults({ search, queue, nowPlaying, locked, pending, songLimit, acceptVideos = true, isPending, onAdd, onToggleVote }: ResultsProps) {
  const block = addBlockReason(locked, pending, songLimit)
  if (search.status === 'idle') return null
  const message =
    search.status === 'short'
      ? t.guest.searchMinChars
      : search.status === 'error'
        ? search.error === 'rate_limited'
          ? t.guest.searchRateLimited
          : t.guest.searchFailed
        : search.status === 'done' && search.results.length === 0
          ? t.guest.noResults
          : null
  return (
    <section className="flex flex-col gap-2" data-testid="search-results" data-status={search.status}>
      {search.status === 'loading' && <p className="px-1 text-sm text-muted">{t.guest.searching}</p>}
      {message && <p className="px-1 py-6 text-center text-muted">{message}</p>}
      <ul className={`flex flex-col gap-2 ${search.status === 'loading' ? 'opacity-50' : ''}`}>
        {search.results.map((song) => (
          <li key={song.videoId} className="flex items-center gap-3 rounded-2xl bg-surface p-2.5" data-testid="search-result" data-title={song.title} data-kind={song.kind}>
            {song.thumbnail ? (
              <img src={song.thumbnail} alt="" className="h-12 w-12 shrink-0 rounded-xl object-cover" loading="lazy" />
            ) : (
              <div className="h-12 w-12 shrink-0 rounded-xl bg-surface-2" />
            )}
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 truncate font-semibold">
                <span className="truncate">{song.title}</span>
                <KindBadge song={song} />
              </p>
              <p className="truncate text-sm text-muted">
                {song.artist} · {formatDuration(song.durationSeconds)}
              </p>
            </div>
            <ResultAction
              videosOff={!acceptVideos && song.kind === 'video'}
              songLimit={songLimit}
              song={song}
              queue={queue}
              nowPlaying={nowPlaying}
              block={block}
              isPending={isPending}
              onAdd={onAdd}
              onToggleVote={onToggleVote}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

function ResultAction({
  videosOff,
  songLimit,
  song,
  queue,
  nowPlaying,
  block,
  isPending,
  onAdd,
  onToggleVote,
}: {
  videosOff: boolean
  songLimit: number
  song: Song
  queue: QueueItem[]
  nowPlaying: QueueItem | null
  block: BlockReason
  isPending: (key: string) => boolean
  onAdd: (song: Song) => void
  onToggleVote: (item: QueueItem) => void
}) {
  const status = songStatus(song, queue, nowPlaying)
  const base = 'flex min-h-11 shrink-0 items-center gap-1.5 rounded-2xl px-4 text-sm font-semibold disabled:cursor-not-allowed'

  if (status.kind === 'playing') {
    return (
      <button disabled className={`${base} bg-surface-2 text-muted`} data-testid="result-action" data-state="playing">
        {t.guest.playingNow}
      </button>
    )
  }
  if (status.kind === 'queued') {
    const { item } = status
    const busy = isPending(item.id)
    if (item.canVote === false) {
      return (
        <button disabled title={t.queue.importLocked} className={`${base} bg-surface-2 text-muted`} data-testid="result-action" data-state="import-locked">
          <LockIcon className="h-4 w-4" />
          {t.queue.playlist} {item.votes}
        </button>
      )
    }
    return (
      <button
        onClick={() => onToggleVote(item)}
        disabled={busy}
        className={`${base} ${item.votedByMe ? 'bg-accent/20 text-accent-2' : 'bg-surface-2 text-ink hover:bg-line'}`}
        data-testid="result-action"
        data-state={item.votedByMe ? 'voted' : 'queued'}
      >
        {item.votedByMe ? <CheckIcon className="h-4 w-4" /> : <VoteIcon className="h-4 w-4" />}
        {item.votedByMe ? t.guest.voted : t.guest.inQueueVote} {item.votes}
      </button>
    )
  }
  // 'add' or 'autoplay' (adding an autoplay song promotes it, so the cap and lock apply)
  const busy = isPending(song.videoId)
  if (videosOff) {
    return (
      <button disabled className={`${base} bg-surface-2 text-muted`} data-testid="result-action" data-state="videos-off">
        {t.guest.videosOff}
      </button>
    )
  }
  if (block) {
    return (
      <button disabled className={`${base} bg-surface-2 text-muted`} data-testid="result-action" data-state={`blocked-${block}`}>
        {block === 'locked' ? t.guest.blockedLocked : t.guest.blockedCap(songLimit)}
      </button>
    )
  }
  return (
    <button
      onClick={() => onAdd(song)}
      disabled={busy}
      className={`${base} bg-accent-grad text-white hover:brightness-110 disabled:opacity-60`}
      data-testid="result-action"
      data-state="add"
    >
      <PlusIcon className="h-4 w-4" />
      {busy ? t.guest.adding : t.guest.add}
    </button>
  )
}
