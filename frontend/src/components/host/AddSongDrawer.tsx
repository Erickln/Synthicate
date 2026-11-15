import { useState } from 'react'
import { useEscape } from '../../hooks/useEscape'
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
 * Playlist import lives in the host controls panel.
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
  const search = useSongSearch(query)
  const acceptVideos = useRoomStore((st) => st.acceptVideos)

  useEscape(onClose)

  return (
    <div className="glass-strong fixed inset-y-0 left-0 z-30 flex w-[min(720px,92vw)] animate-pop-in flex-col gap-4 rounded-r-3xl p-6 shadow-2xl" role="dialog" aria-label={t.host.addTitle} data-testid="add-song-drawer">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">{t.host.addTitle}</h2>
        <button onClick={onClose} aria-label={t.host.closeDrawer} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-ink" data-testid="close-drawer">
          <CloseIcon className="h-6 w-6" />
        </button>
      </div>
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
