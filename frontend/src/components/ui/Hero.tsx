import type { ReactNode } from 'react'
import { t } from '../../i18n/en'
import type { QueueItem } from '../../types/ws'
import { LockIcon, MusicBars, PauseIcon } from '../icons'
import { KindBadge } from '../media'
import { AddedByLabel, ItemBadges } from './queue'
import { ArtistLink, SongLink } from './SongLink'

/**
 * Now-playing text block: status line, big title, artist, who requested it and its votes. The
 * same component drives the host's stream and the guests' page (the test ids differ).
 */
export function NowPlayingInfo({
  item,
  paused,
  locked = false,
  empty,
  testid,
  titleTestid,
  size = 'lg',
  aside,
  children,
}: {
  item: QueueItem | null
  paused: boolean
  locked?: boolean
  empty: string
  testid: string
  titleTestid: string
  /** md: compact (the host's half-width hero), lg: default, xl: big. */
  size?: 'md' | 'lg' | 'xl'
  /** md only: extra controls at the end of the right-hand meta block (the host's Like heart). */
  aside?: ReactNode
  children?: ReactNode
}) {
  return (
    <section className={`flex min-w-0 flex-1 flex-col ${size === 'md' ? 'gap-2' : 'gap-3'}`} data-testid={testid}>
      <div className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-[0.25em]">
        <span className={`inline-flex items-center gap-2 ${paused && item ? 'text-warn' : 'text-accent-2'}`}>
          {paused && item ? <PauseIcon className="h-4 w-4" /> : <MusicBars className="h-4 w-4" playing={!!item} />}
          {paused && item ? t.host.paused : t.guest.nowPlaying}
        </span>
        {locked && (
          <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 tracking-wider text-muted" data-testid="badge-locked">
            <LockIcon className="h-3.5 w-3.5" />
            {t.host.locked}
          </span>
        )}
      </div>
      {item && size === 'md' ? (
        // The host's hero: title on the left, artist + tags + Like on the right (wraps below when narrow).
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2" data-testid="hero-row">
          {/* Fixed size whatever the song: the title always takes 2 lines, the details 3 rows. */}
          <h2 className="h-[2lh] min-w-0 flex-[1_1_13rem] overflow-hidden text-2xl font-black leading-tight tracking-tight xl:text-4xl">
            <span className="line-clamp-2 break-words" data-testid={titleTestid}>
              <SongLink song={item.song} />
            </span>
          </h2>
          <div className="flex min-w-0 flex-[0_1_15rem] flex-col items-end gap-1 text-right" data-testid="hero-meta">
            <div className="flex h-10 max-w-full items-center gap-2">
              <ArtistLink song={item.song} className="truncate text-base font-semibold text-ink/90 xl:text-xl" />
              {aside}
            </div>
            <p className="flex h-6 max-w-full flex-nowrap items-center justify-end gap-x-2 overflow-hidden whitespace-nowrap text-sm text-muted">
              <KindBadge song={item.song} />
              {!item.isAutoplay && <span>{t.queue.requestedBy}</span>}
              <AddedByLabel item={item} />
              {item.votes > 0 && (
                <>
                  <span aria-hidden>·</span>
                  <span>{t.host.votes(item.votes)}</span>
                </>
              )}
            </p>
            <div className="flex h-6 justify-end overflow-hidden">
              <ItemBadges item={item} />
            </div>
          </div>
        </div>
      ) : item ? (
        <div className="min-w-0">
          <h2 className={`h-[2lh] overflow-hidden font-black leading-tight tracking-tight ${size === 'xl' ? 'text-2xl md:text-3xl xl:text-4xl' : 'text-2xl lg:text-3xl'}`}>
            <span className="line-clamp-2 break-words" data-testid={titleTestid}>
              <SongLink song={item.song} />
            </span>
          </h2>
          <p className={`mt-1 truncate font-medium text-ink/85 ${size === 'xl' ? 'text-xl' : 'text-lg'}`}>
            <ArtistLink song={item.song} />
          </p>
          <p className="mt-1.5 flex h-6 flex-nowrap items-center gap-x-2 overflow-hidden whitespace-nowrap text-sm text-muted">
            <KindBadge song={item.song} />
            {!item.isAutoplay && <span>{t.queue.requestedBy}</span>}
            <AddedByLabel item={item} />
            {item.votes > 0 && (
              <>
                <span aria-hidden>·</span>
                <span>{t.host.votes(item.votes)}</span>
              </>
            )}
          </p>
          <div className="h-6 overflow-hidden">
            <ItemBadges item={item} />
          </div>
        </div>
      ) : (
        <p className={`flex items-center text-xl font-semibold text-muted ${size === 'md' ? 'min-h-24' : 'min-h-36'}`}>{empty}</p>
      )}
      {children}
    </section>
  )
}
