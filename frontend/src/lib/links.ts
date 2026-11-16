// Links to a song's page and its artist's page on YouTube Music (or YouTube for official videos).
import type { Song } from '../types/ws'

/** Songs open on YouTube Music; official music videos open on YouTube. */
export function songUrl(song: Pick<Song, 'videoId' | 'kind'>): string {
  const id = encodeURIComponent(song.videoId)
  return song.kind === 'video' ? `https://www.youtube.com/watch?v=${id}` : `https://music.youtube.com/watch?v=${id}`
}

/** The artist's YouTube Music channel, or a YouTube Music search for the name when the ID is unknown. */
export function artistUrl(song: Pick<Song, 'artist' | 'artistId'>): string {
  if (song.artistId && /^[A-Za-z0-9_-]{1,64}$/.test(song.artistId)) return `https://music.youtube.com/channel/${song.artistId}`
  const first = song.artist.split(',')[0]?.trim() ?? ''
  return `https://music.youtube.com/search?q=${encodeURIComponent(first)}`
}
