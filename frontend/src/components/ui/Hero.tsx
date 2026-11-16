import type { ReactNode } from 'react'
import { t } from '../../i18n/en'
import { largeArt } from '../../lib/format'
import type { QueueItem } from '../../types/ws'
import { LockIcon, MusicBars, PauseIcon } from '../icons'
import { KindBadge } from '../media'
import { AddedByLabel, ItemBadges } from './queue'
import { ArtistLink, SongLink } from './SongLink'

/** Large album art for the hero (square, rounded, with a soft glow). */
export function HeroArt({ item, className = 'h-40 w-40' }: { item: QueueItem | null; className?: string }) {
  const src = largeArt(item?.song.thumbnail)
  return src ? (
    <img key={src} src={src} alt="" className={`shrink-0 animate-fade-in rounded-3xl object-cover shadow-2xl shadow-black/60 ring-1 ring-white/10 ${className}`} data-testid="hero-art" />
  ) : (
    <div className={`flex shrink-0 items-center justify-center rounded-3xl bg-surface-2 text-muted ring-1 ring-white/10 ${className}`} data-testid="hero-art">
      <MusicBars className="h-10 w-10" playing={false} />
    </div>
  )
}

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
      {item ? (
        <div className="min-w-0">
          <h2 className={`font-black leading-tight tracking-tight ${size === 'xl' ? 'text-2xl md:text-3xl xl:text-4xl' : size === 'md' ? 'text-2xl xl:text-4xl' : 'text-2xl lg:text-3xl'}`}>
            <span className="line-clamp-2 break-words" data-testid={titleTestid}>
              <SongLink song={item.song} />
            </span>
          </h2>
          {/* The host's compact hero (md) puts the artist and "requested by" on one line. */}
          {size !== 'md' && (
            <p className={`mt-1 truncate font-medium text-ink/85 ${size === 'xl' ? 'text-xl' : 'text-lg'}`}>
              <ArtistLink song={item.song} />
            </p>
          )}
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
            {size === 'md' && (
              <>
                <ArtistLink song={item.song} className="text-base font-medium text-ink/85 xl:text-xl" />
                <span aria-hidden>·</span>
              </>
            )}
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
          <ItemBadges item={item} />
        </div>
      ) : (
        <p className="text-xl font-semibold text-muted">{empty}</p>
      )}
      {children}
    </section>
  )
}
