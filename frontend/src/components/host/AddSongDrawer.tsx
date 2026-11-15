import { useEffect, useState, type FormEvent } from 'react'
import { useSongSearch } from '../../hooks/useSongSearch'
import type { SendFn } from '../../hooks/useRoomConnection'
import { t } from '../../i18n/en'
import { useRoomStore } from '../../stores/roomStore'
import type { QueueItem } from '../../types/ws'
import { SearchBar, SearchResults } from '../guest/SearchPanel'
import { CloseIcon } from '../icons'

/**
 * The host's search-and-add drawer (on the streamed screen, over the player). Same search as
 * guests; the host is exempt from the song limit and the lock, and their songs are "Host picks".
 */
export function AddSongDrawer({
  send,
  queue,
  nowPlaying,
  onClose,
}: {
  send: SendFn
  queue: QueueItem[]
  nowPlaying: QueueItem | null
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [playlistUrl, setPlaylistUrl] = useState('')
  const search = useSongSearch(query)
  const acceptVideos = useRoomStore((st) => st.acceptVideos)

  const importPlaylist = (e: FormEvent) => {
    e.preventDefault()
    if (!playlistUrl.trim()) return
    if (send('host_import_playlist', { url: playlistUrl.trim() })) setPlaylistUrl('')
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-y-0 left-0 z-30 flex w-[min(760px,62vw)] flex-col gap-4 bg-bg/95 p-6 shadow-2xl backdrop-blur" role="dialog" aria-label={t.host.addTitle} data-testid="add-song-drawer">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">{t.host.addTitle}</h2>
        <button onClick={onClose} aria-label={t.host.closeDrawer} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-ink" data-testid="close-drawer">
          <CloseIcon className="h-6 w-6" />
        </button>
      </div>
      <form onSubmit={importPlaylist} className="flex flex-col gap-2 rounded-2xl bg-surface p-3" data-testid="import-form">
        <label className="text-sm font-semibold text-muted" htmlFor="playlist-url">
          {t.host.importTitle}
        </label>
        <div className="flex gap-2">
          <input
            id="playlist-url"
            value={playlistUrl}
            onChange={(e) => setPlaylistUrl(e.target.value)}
            placeholder={t.host.importPlaceholder}
            className="min-w-0 flex-1 rounded-xl bg-surface-2 px-3 py-2 text-base outline-none focus:ring-2 focus:ring-accent"
            data-testid="import-url"
          />
          <button type="submit" className="rounded-xl bg-accent px-4 font-semibold text-white hover:bg-accent-2" data-testid="import-submit">
            {t.host.importButton}
          </button>
        </div>
      </form>
      <SearchBar value={query} onChange={setQuery} autoFocus />
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        <SearchResults
          search={search}
          queue={queue}
          nowPlaying={nowPlaying}
          locked={false}
          pending={0}
          songLimit={0}
          acceptVideos={acceptVideos}
          isPending={() => false}
          onAdd={(song) => send('add_song', { song })}
          onToggleVote={(item) => send('toggle_vote', { itemId: item.id })}
        />
      </div>
    </div>
  )
}
