import { useCallback, useState } from 'react'
import { useParams } from 'react-router'
import { EndScreen, Toasts } from '../components/common'
import { Banners, GuestHeader, NicknamePrompt, NowPlayingCard } from '../components/guest/GuestChrome'
import { QueueList } from '../components/guest/QueueList'
import { SearchBar, SearchResults } from '../components/guest/SearchPanel'
import { useRoomConnection } from '../hooks/useRoomConnection'
import { useSongSearch } from '../hooks/useSongSearch'
import { t } from '../i18n/en'
import { isValidRoomCode } from '../lib/api'
import { myPendingCount } from '../lib/guest'
import { getNickname, hasChosenNickname, setNickname } from '../lib/identity'
import { useRoomStore } from '../stores/roomStore'
import type { QueueItem, Song } from '../types/ws'

export default function JoinPage() {
  const code = (useParams().code ?? '').toUpperCase()
  const [nickname, setNick] = useState(getNickname)
  const [chosen, setChosen] = useState(hasChosenNickname)

  if (!isValidRoomCode(code)) return <EndScreen reason="room_not_found" />
  if (!chosen) {
    return (
      <NicknamePrompt
        initial=""
        onDone={(n) => {
          setNickname(n)
          setNick(n)
          setChosen(true)
        }}
      />
    )
  }
  return (
    <GuestRoom
      code={code}
      nickname={nickname}
      onRename={(n) => {
        setNickname(n)
        setNick(n)
      }}
    />
  )
}

/** A guest action waiting for the server: cleared by the next queue update or its own error. */
interface Pending {
  requestId: string
  queue: QueueItem[]
}

function GuestRoom({ code, nickname, onRename }: { code: string; nickname: string; onRename: (n: string) => void }) {
  // Changing the nickname reconnects (it's part of join_room) and applies to future songs.
  const send = useRoomConnection(code, { nickname })
  const { status, queue, nowPlaying, paused, locked, songLimit, hostConnected, synced, end, lastError } = useRoomStore()
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [pending, setPending] = useState<Record<string, Pending>>({})
  const search = useSongSearch(query)
  const mine = myPendingCount(queue)
  const atLimit = songLimit > 0 && mine >= songLimit
  const searching = query.trim().length > 0
  const online = status === 'open'

  // Pending is derived (no effects): an entry is live only while the queue is unchanged since the
  // action and no error came back for its requestId.
  const isPending = useCallback(
    (key: string) => {
      const p = pending[key]
      return !!p && p.queue === queue && lastError?.requestId !== p.requestId
    },
    [pending, queue, lastError],
  )
  const track = (key: string, requestId: string | null) => {
    if (requestId) setPending((prev) => ({ ...prev, [key]: { requestId, queue } }))
  }
  const add = (song: Song) => track(song.videoId, send('add_song', { song }))
  const toggleVote = (item: QueueItem) => track(item.id, send('toggle_vote', { itemId: item.id }))

  if (end) return <EndScreen reason={end} />

  return (
    <div className="min-h-full pb-[env(safe-area-inset-bottom)]" data-testid="guest-page">
      <GuestHeader code={code} status={status} nickname={nickname} onRename={() => setRenaming(true)} />

      <main className="mx-auto flex max-w-6xl flex-col gap-4 p-4 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:p-6" data-testid="guest-layout">
        {/* Left (desktop) / top (phone): status, search, results */}
        <div className="flex min-w-0 flex-col gap-4">
          <Banners hostAway={synced && online && !hostConnected} locked={locked} />
          <NowPlayingCard item={nowPlaying} paused={paused} queued={queue.length} />
          <div className="sticky top-[4.25rem] z-10 -mx-4 bg-bg/90 px-4 py-1 backdrop-blur lg:static lg:mx-0 lg:bg-transparent lg:p-0">
            <SearchBar value={query} onChange={setQuery} />
          </div>
          <p
            className={`px-1 text-sm ${atLimit ? 'text-warn' : 'text-muted'}`}
            data-testid="pending-count"
            data-count={mine}
            data-limit={songLimit}
          >
            {atLimit && !locked ? t.guest.capReached(songLimit) : t.guest.yourSongs(mine, songLimit)}
          </p>
          <SearchResults
            search={search}
            queue={queue}
            nowPlaying={nowPlaying}
            locked={locked}
            pending={mine}
            songLimit={songLimit}
            isPending={isPending}
            onAdd={add}
            onToggleVote={toggleVote}
          />
        </div>

        {/* Right (desktop) / below (phone, hidden while searching): the live queue */}
        <div className={`min-w-0 ${searching ? 'hidden lg:block' : ''}`}>
          <QueueList queue={queue} synced={synced} isPending={isPending} onToggleVote={toggleVote} />
        </div>
      </main>

      {renaming && (
        <NicknamePrompt
          initial={nickname}
          onCancel={() => setRenaming(false)}
          onDone={(n) => {
            setRenaming(false)
            if (n !== nickname) onRename(n)
          }}
        />
      )}
      <Toasts />
    </div>
  )
}
