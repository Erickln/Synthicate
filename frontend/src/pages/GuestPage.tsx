import { useCallback, useEffect, useState } from 'react'
import { ControlsPanel } from '../components/ControlsPanel'
import { FirstSongTip } from '../components/guest/FirstSongTip'
import { LyricsDock } from '../components/LyricsDock'
import { SplitPane } from '../components/ui/SplitPane'
import { ChaosLayer } from '../effects/chaos/ChaosLayer'
import { EffectsLayer } from '../effects/EffectsLayer'
import { ConfirmDialog, EndScreen, Toasts, WaitingScreen } from '../components/common'
import { Banners, GuestHeader, NicknamePrompt } from '../components/guest/GuestChrome'
import { JukeboxCard } from '../components/guest/JukeboxCard'
import { ListenPlayer } from '../components/guest/ListenPlayer'
import { PeoplePanel } from '../components/PeopleList'
import { NowPlayingInfo } from '../components/ui/Hero'
import { Backdrop } from '../components/ui/overlay'
import { PlayedList } from '../components/ui/PlayedList'
import { QueueList } from '../components/guest/QueueList'
import { SearchBar, SearchResults } from '../components/guest/SearchPanel'
import { CrossfadeControl, VolumeControl } from '../components/media'
import { useActiveSession } from '../hooks/useActiveSession'
import { useCrossfade } from '../hooks/useCrossfade'
import { useLocalVolume } from '../hooks/useLocalVolume'
import { useRoomConnection } from '../hooks/useRoomConnection'
import { useSongSearch } from '../hooks/useSongSearch'
import { t } from '../i18n/en'
import { addBlockReason, myPendingCount, powersOf, protectedIds } from '../lib/guest'
import { getNickname, hasChosenNickname, setNickname } from '../lib/identity'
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
  const { status, queue, nowPlaying, history, autoplayStyle, hostAudioOnly, paused, positionMs, receivedAt, locked, songLimit, acceptVideos, hostConnected, synced, end, lastError, role, roster, publicId } =
    useRoomStore()
  const powers = powersOf(role)
  const isCohost = role === 'cohost'
  // Moderators and the co-host are exempt from the limit and lock and get row actions.
  const isMod = powers !== 'none'
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [pending, setPending] = useState<Record<string, Pending>>({})
  const [volume, setVolume] = useLocalVolume()
  const [crossfade, setCrossfade] = useCrossfade()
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
  const removeMine = (item: QueueItem) => track('rm:' + item.id, send('remove_own_song', { itemId: item.id }))
  const toggleVoteOff = (item: QueueItem) => track('off:' + item.id, send('toggle_remove_vote', { itemId: item.id }))
  const [dialog, setDialog] = useState<'clear' | 'end' | null>(null)
  const modActions = {
    moveTop: (item: QueueItem) => send('host_move_song', { itemId: item.id, toIndex: 0 }),
    unpin: (item: QueueItem) => send('host_unpin_song', { itemId: item.id }),
    remove: (item: QueueItem) => send('host_remove_song', { itemId: item.id }),
    ban: (item: QueueItem) => item.addedBy && send('host_ban_guest', { publicId: item.addedBy.publicId }),
    playNow: isCohost ? (item: QueueItem) => send('host_play_now', { itemId: item.id }) : undefined,
    // Moderators can't ban staff; the co-host can ban moderators (the server enforces it too).
    protectedIds: protectedIds(roster, powers),
  }

  const current = nowPlaying?.id ?? ''

  return (
    <div className="min-h-full pb-[env(safe-area-inset-bottom)]" data-testid="guest-page" data-room={code}>
      <Backdrop art={nowPlaying?.song.thumbnail} videoId={nowPlaying?.song.videoId} />
      <GuestHeader status={status} nickname={nickname} onRename={() => setRenaming(true)} />

      <SplitPane
        storageKey="syn.split.guest"
        defaultPct={53}
        minWidth={1024}
        alignStart
        className="mx-auto max-w-7xl p-4 lg:p-6"
        stackedClassName="flex flex-col gap-5"
        testid="guest-layout"
        left={
        <div className="flex min-w-0 flex-col gap-4">
          <Banners hostAway={synced && online && !hostConnected} locked={locked} />

          {/* Every guest listens on their own device (the volume slider / mute silence it), unless the
              host turned on Host Audio Mode: then the page is a jukebox remote and nothing plays here. */}
          <section className="glass flex flex-col gap-4 rounded-3xl p-4 sm:p-5" data-testid="player-card" data-host-audio={hostAudioOnly}>
            {hostAudioOnly ? (
              <JukeboxCard item={nowPlaying} timeline={{ positionMs, receivedAt, paused }} />
            ) : (
              <ListenPlayer item={nowPlaying} timeline={{ positionMs, receivedAt, paused }} volume={volume} crossfade={crossfade} />
            )}
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
              <NowPlayingInfo
                item={nowPlaying}
                paused={paused}
                empty={queue.length > 0 ? t.guest.waitingForHost : t.guest.nothingPlaying}
                testid="guest-now-playing"
                titleTestid="guest-now-title"
              />
            </div>
            {!hostAudioOnly && (
              <div className="flex flex-col gap-2">
                <VolumeControl volume={volume} onChange={setVolume} large className="w-full" />
                <CrossfadeControl seconds={crossfade} onChange={setCrossfade} tip={t.media.crossfadeTipGuest} />
              </div>
            )}
          </section>

          {isMod && (
            <ControlsPanel
              disabled={!online}
              hasSong={!!nowPlaying}
              paused={paused}
              locked={locked}
              songLimit={songLimit}
              onSkip={() => send('host_skip', { currentItemId: current })}
              onPauseToggle={() => send(paused ? 'host_resume' : 'host_pause', {})}
              onRestart={() => send('host_restart_song', { currentItemId: current })}
              onLockToggle={() => send('host_lock_queue', { locked: !locked })}
              onSongLimit={(limit) => send('host_set_song_limit', { limit })}
              title={isCohost ? t.admin.cohostTitle : undefined}
              host={
                isCohost
                  ? {
                      acceptVideos,
                      onClearQueue: () => setDialog('clear'),
                      onAcceptVideos: (accept) => send('host_set_accept_videos', { accept }),
                      onImport: (url) => !!send('host_import_playlist', { url }),
                      onEnd: () => setDialog('end'),
                      autoplayStyle,
                      onAutoplayStyle: (style) => send('host_set_autoplay_style', { style }),
                      hostAudio: hostAudioOnly,
                      onHostAudio: (on) => send('host_set_host_audio', { on }),
                    }
                  : undefined
              }
            />
          )}

          <div className="sticky top-[4.5rem] z-10 -mx-4 px-4 py-1 lg:static lg:mx-0 lg:p-0">
            <FirstSongTip active={synced && online && powers === 'none' && !searching} added={mine > 0}>
              <SearchBar value={query} onChange={setQuery} />
            </FirstSongTip>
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
        }
        right={
        /* Right column: the queue grows to fill the screen height; the people list sits under it
            and can be collapsed (the queue then takes the space). Stacked on phones. */
        <div
          className={`min-w-0 flex-col gap-4 lg:sticky lg:top-[5.25rem] lg:flex lg:h-[calc(100dvh-6.75rem)] ${searching ? 'hidden' : 'flex'}`}
          data-testid="guest-right"
        >
          <LyricsDock />
          <PlayedList
            history={history}
            queue={queue}
            nowPlaying={nowPlaying}
            onAdd={add}
            onPlayNow={isCohost ? (song) => send('host_play_song', { videoId: song.videoId }) : undefined}
            blocked={isMod ? null : addBlockReason(locked, mine, songLimit)}
            isPending={isPending}
          />
          <QueueList queue={queue} synced={synced} isPending={isPending} onToggleVote={toggleVote} onRemoveMine={removeMine} onToggleVoteOff={toggleVoteOff} mod={isMod ? modActions : undefined} />
          <PeoplePanel
            users={roster}
            myPublicId={publicId}
            canManage={isCohost && online}
            onSetModerator={(u, moderator) => send('host_set_moderator', { publicId: u.publicId, moderator })}
          />
        </div>
        }
      />
      <EffectsLayer />
      <ChaosLayer />

      {dialog === 'clear' && (
        <ConfirmDialog
          title={t.host.confirmClearTitle}
          body={t.host.confirmClearBody}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null)
            send('host_clear_queue', {})
          }}
        />
      )}
      {dialog === 'end' && (
        <ConfirmDialog
          title={t.host.confirmEndTitle}
          body={t.host.confirmEndBody}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null)
            send('host_close_room', {})
          }}
        />
      )}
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
