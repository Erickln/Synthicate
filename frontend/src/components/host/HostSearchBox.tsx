import { useCallback, useState, type FormEvent } from 'react'
import { useEscape } from '../../hooks/useEscape'
import type { SendFn } from '../../hooks/useRoomConnection'
import { useSongSearch } from '../../hooks/useSongSearch'
import { t } from '../../i18n/en'
import { looksLikeImport } from '../../lib/lyrics'
import { useRoomStore } from '../../stores/roomStore'
import type { QueueItem } from '../../types/ws'
import { SearchResults } from '../guest/SearchPanel'
import { CloseIcon, ListIcon, SearchIcon } from '../icons'
import { Tip } from '../ui/Tip'

export const HOST_SEARCH_ID = 'host-search-input'

/**
 * The host's add-song box, like the guests' search: type to search (results open above, over the
 * player, so the controls stay put), or paste a playlist / song link to import it. `A` focuses it.
 */
export function HostSearchBox({ send, queue, nowPlaying, disabled }: { send: SendFn; queue: QueueItem[]; nowPlaying: QueueItem | null; disabled: boolean }) {
  const [text, setText] = useState('')
  const isImport = looksLikeImport(text)
  const search = useSongSearch(isImport ? '' : text)
  const acceptVideos = useRoomStore((s) => s.acceptVideos)
  const open = !isImport && text.trim().length > 0
  useEscape(useCallback(() => setText(''), []))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (isImport && send('host_import_playlist', { url: text.trim() })) setText('')
  }

  return (
    <form onSubmit={submit} className="relative flex gap-2" data-testid="host-search-form">
      <div className="relative min-w-0 flex-1">
        <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
        <input
          id={HOST_SEARCH_ID}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t.hostSearch.placeholder}
          aria-label={t.hostSearch.placeholder}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          className="min-h-11 w-full rounded-2xl bg-surface-2 py-2 pl-11 pr-10 text-base outline-none placeholder:text-muted focus:ring-2 focus:ring-accent"
          data-testid="host-search"
        />
        {text && (
          <button type="button" onClick={() => setText('')} aria-label={t.hostSearch.close} className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-xl text-muted hover:text-ink" data-testid="host-search-clear">
            <CloseIcon className="h-4 w-4" />
          </button>
        )}
      </div>
      {isImport && (
        <Tip attach text={t.hostSearch.importTip}>
          <button type="submit" disabled={disabled} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-2xl bg-accent-grad px-5 text-base font-semibold text-white hover:brightness-110 disabled:opacity-40" data-testid="import-submit">
            <ListIcon className="h-4 w-4" /> {t.hostSearch.import}
          </button>
        </Tip>
      )}
      {open && (
        <div className="glass-strong absolute bottom-full left-0 right-0 z-30 mb-2 max-h-[min(62vh,600px)] animate-pop-in overflow-y-auto rounded-3xl p-3 shadow-2xl" data-testid="host-search-results">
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
      )}
    </form>
  )
}
