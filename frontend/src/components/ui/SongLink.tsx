import type { ReactNode } from 'react'
import { artistUrl, songUrl } from '../../lib/links'
import type { Song } from '../../types/ws'

const linkCls = 'decoration-2 underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none'

/** The song title, linking to its YouTube Music page (YouTube for official videos). New tab. */
export function SongLink({ song, className = '', children }: { song: Song; className?: string; children?: ReactNode }) {
  return (
    <a href={songUrl(song)} target="_blank" rel="noopener noreferrer" className={`${linkCls} ${className}`} title={song.title} data-testid="song-link">
      {children ?? song.title}
    </a>
  )
}

/** The artist name(s), linking to the (first) artist's YouTube Music page. New tab. */
export function ArtistLink({ song, className = '' }: { song: Song; className?: string }) {
  return (
    <a href={artistUrl(song)} target="_blank" rel="noopener noreferrer" className={`${linkCls} ${className}`} title={song.artist} data-testid="artist-link">
      {song.artist}
    </a>
  )
}
