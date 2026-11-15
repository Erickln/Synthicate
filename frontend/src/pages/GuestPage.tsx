import { useCallback, useEffect, useState } from 'react'
import { EndScreen, Toasts, WaitingScreen } from '../components/common'
import { Banners, GuestHeader, NicknamePrompt, NowPlayingCard } from '../components/guest/GuestChrome'
import { ListenPlayer } from '../components/guest/ListenPlayer'
import { ModeratorPanel } from '../components/guest/ModeratorPanel'
import { PeopleList } from '../components/PeopleList'
import { QueueList } from '../components/guest/QueueList'
import { SearchBar, SearchResults } from '../components/guest/SearchPanel'
import { VolumeControl } from '../components/media'
import { useActiveSession } from '../hooks/useActiveSession'
import { useLocalVolume } from '../hooks/useLocalVolume'
import { useRoomConnection } from '../hooks/useRoomConnection'
import { useSongSearch } from '../hooks/useSongSearch'
import { t } from '../i18n/en'
import { myPendingCount } from '../lib/guest'
import { getNickname, hasChosenNickname, setNickname } from '../lib/identity'
import { getListenPref, setListenPref } from '../lib/prefs'
import { useRoomStore } from '../stores/roomStore'
import type { EndReason, QueueItem, Song } from '../types/ws'

/**
 * Single-room mode: the base URL is the guest view. It finds the running party by itself (no
 * room code), waits if none is running, and rejoins the next party after one ends.
 */
export default function GuestPage() {
  const [nickname, setNick] = useState(getNickname)
  const [chosen, setChosen] = useState(hasChosenNickname)
  const [ended, setEnded] = useState<{ code: string; reason: EndReason } | null>(null)
  const code = useActiveSession(ended?.code ?? null)

  if (!chosen) {
    return (
      <NicknamePrompt
        initial=""
        onDone={(n) => {
          // This submit is also the user gesture that lets the page play sound later.
          setNickname(n)
          setNick(n)
          setChosen(true)
        }}
      />
    )
  }
  if (code) {
    return (
      <GuestRoom
        key={code}
        code={code}
        nickname={nickname}
        onRename={(n) => {
          setNickname(n)
          setNick(n)
        }}
        onEnded={(reason) => setEnded({ code, reason })}
      />
    )
  }
  if (ended) return <EndScreen reason={ended.reason} note={t.session.autoRejoin} />
  return <WaitingScreen title={t.session.waitingTitle} hint={t.session.waitingHint} />
}

/** A guest action waiting for the server: cleared by the next queue update or its own error. */
interface Pending {
  requestId: string
  queue: QueueItem[]
}

function GuestRoom({
  code,
  nickname,
  onRename,
  onEnded,
}: {
  code: string
  nickname: string
  onRename: (n: string) => void
  onEnded: (reason: EndReason) => void
}) {
  // Changing the nickname reconnects (it's part of join_room) and applies to future songs.
  const send = useRoomConnection(code, { nickname })
  const { status, queue, nowPlaying, paused, positionMs, receivedAt, locked, songLimit, acceptVideos, hostConnected, synced, end, lastError, role, roster, publicId } =
    useRoomStore()
  const isMod = role === 'moderator'
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [pending, setPending] = useState<Record<string, Pending>>({})
  const [listening, setListening] = useState(getListenPref)
  const [volume, setVolume] = useLocalVolume()
  const search = useSongSearch(query)
  const mine = myPendingCount(queue)
  const atLimit = !isMod && songLimit > 0 && mine >= songLimit
  const searching = query.trim().length > 0
  const online = status === 'open'

  // Read the store's current state, not the rendered value: right after mounting for a new party,
  // the render still holds the previous party's `end` (the connection hook resets it first).
  useEffect(() => {
    const current = useRoomStore.getState().end
    if (current) onEnded(current)
  }, [end, onEnded])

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
  // Moderators can't ban the host or other moderators (the server enforces it too).
  const protectedIds = new Set(roster.filter((u) => u.role !== 'guest').map((u) => u.publicId))
  const modActions = {
    moveTop: (item: QueueItem) => send('host_move_song', { itemId: item.id, toIndex: 0 }),
    unpin: (item: QueueItem) => send('host_unpin_song', { itemId: item.id }),
    remove: (item: QueueItem) => send('host_remove_song', { itemId: item.id }),
    ban: (item: QueueItem) => item.addedBy && send('host_ban_guest', { publicId: item.addedBy.publicId }),
    protectedIds,
  }
  const toggleListening = () => {
    setListening((on) => {
      setListenPref(!on)
      return !on
    })
  }

  return (
    <div className="min-h-full pb-[env(safe-area-inset-bottom)]" data-testid="guest-page" data-room={code}>
      <GuestHeader status={status} nickname={nickname} onRename={() => setRenaming(true)} />

      <main className="mx-auto flex max-w-6xl flex-col gap-4 p-4 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:p-6" data-testid="guest-layout">
        <div className="flex min-w-0 flex-col gap-4">
          <Banners hostAway={synced && online && !hostConnected} locked={locked} />

          <section className="flex flex-col gap-3 rounded-2xl bg-surface p-3" data-testid="player-card" data-listening={listening}>
            {listening && <ListenPlayer item={nowPlaying} timeline={{ positionMs, receivedAt, paused }} volume={volume} />}
            <NowPlayingCard item={nowPlaying} paused={paused} queued={queue.length} compact={listening} />
            <div className="flex flex-wrap items-center gap-2">
              {listening && <VolumeControl volume={volume} onChange={setVolume} className="min-w-40 flex-1" />}
              <button
                onClick={toggleListening}
                className={`min-h-11 rounded-xl px-4 text-sm font-semibold ${listening ? 'bg-surface-2 text-muted hover:bg-line hover:text-ink' : 'bg-accent text-white hover:bg-accent-2'}`}
                data-testid="listen-toggle"
              >
                {listening ? t.listen.stop : t.listen.start}
              </button>
            </div>
          </section>

          {isMod && <ModeratorPanel send={send} nowPlaying={nowPlaying} paused={paused} locked={locked} songLimit={songLimit} />}

          <div className="sticky top-[4.25rem] z-10 -mx-4 bg-bg/90 px-4 py-1 backdrop-blur lg:static lg:mx-0 lg:bg-transparent lg:p-0">
            <SearchBar value={query} onChange={setQuery} />
          </div>
          <p className={`px-1 text-sm ${atLimit ? 'text-warn' : 'text-muted'}`} data-testid="pending-count" data-count={mine} data-limit={songLimit}>
            {atLimit && !locked ? t.guest.capReached(songLimit) : t.guest.yourSongs(mine, songLimit)}
          </p>
          <SearchResults
            search={search}
            queue={queue}
            nowPlaying={nowPlaying}
            locked={locked && !isMod}
            pending={mine}
            songLimit={isMod ? 0 : songLimit}
            acceptVideos={acceptVideos}
            isPending={isPending}
            onAdd={add}
            onToggleVote={toggleVote}
          />
        </div>

        <div className={`min-w-0 ${searching ? 'hidden lg:block' : ''}`}>
          <div className="flex flex-col gap-4">
            <QueueList queue={queue} synced={synced} isPending={isPending} onToggleVote={toggleVote} mod={isMod ? modActions : undefined} />
            <PeopleList users={roster} myPublicId={publicId} canManage={false} collapsible />
          </div>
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
