import { useCallback, useEffect, useRef, useState } from 'react'
import { ConfirmDialog, ConnectionPill, EndScreen, Toasts, WaitingScreen } from '../components/common'
import { HostPlayer, type HostPlayerHandle } from '../components/host/HostPlayer'
import { AddSongDrawer } from '../components/host/AddSongDrawer'
import { HostControls, JoinPanel, NowPlaying, UpNext } from '../components/host/HostPanels'
import { SortableQueue } from '../components/host/SortableQueue'
import { PeopleList } from '../components/PeopleList'
import { usePublicUrl } from '../hooks/usePublicUrl'
import { useLocalVolume } from '../hooks/useLocalVolume'
import { useRoomConnection } from '../hooks/useRoomConnection'
import { t } from '../i18n/en'
import { ApiError, claimHost } from '../lib/api'
import { displayName } from '../lib/format'
import { clearHostToken, setHostToken } from '../lib/identity'
import { getShowQr, setShowQr } from '../lib/prefs'
import { useRoomStore } from '../stores/roomStore'
import type { QueueItem } from '../types/ws'

type Dialog = { kind: 'end' } | { kind: 'clear' } | { kind: 'ban'; item: QueueItem } | null

type Claim = { status: 'claiming' } | { status: 'ready'; code: string; token: string } | { status: 'forbidden' } | { status: 'error' }

/**
 * Single-room mode: opening /host starts the party (or takes over the running one) right away.
 * Only the host PC may do this; visitors through the tunnel get "not the host".
 */
export default function HostPage() {
  const [claim, setClaim] = useState<Claim>({ status: 'claiming' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    claimHost()
      .then((r) => {
        if (!alive) return
        setHostToken(r.code, r.hostToken)
        setClaim({ status: 'ready', code: r.code, token: r.hostToken })
      })
      .catch((err) => {
        if (alive) setClaim(err instanceof ApiError && err.status === 403 ? { status: 'forbidden' } : { status: 'error' })
      })
    return () => {
      alive = false
    }
  }, [attempt])

  const restart = () => {
    useRoomStore.getState().reset() // drop the ended party's state before the new one renders
    setClaim({ status: 'claiming' })
    setAttempt((a) => a + 1)
  }
  const restartButton = (label: string) => (
    <button onClick={restart} className="mt-2 rounded-xl bg-accent px-6 py-3 font-semibold text-white hover:bg-accent-2" data-testid="host-restart">
      {label}
    </button>
  )

  switch (claim.status) {
    case 'claiming':
      return <WaitingScreen title={t.session.claiming} />
    case 'forbidden':
      return <EndScreen reason="not_host" />
    case 'error':
      return <EndScreen reason="protocol_error" note={t.session.claimFailed} action={restartButton(t.session.retry)} />
    case 'ready':
      return <HostRoom key={claim.code} code={claim.code} token={claim.token} onRestart={restartButton} />
  }
}

function HostRoom({ code, token, onRestart }: { code: string; token: string; onRestart: (label: string) => React.ReactNode }) {
  const send = useRoomConnection(code, { hostToken: token, nickname: 'Host' })
  const publicBase = usePublicUrl()
  const { status, queue, nowPlaying, paused, positionMs, receivedAt, locked, songLimit, acceptVideos, roster, publicId, end } = useRoomStore()
  const [volume, setVolume] = useLocalVolume()
  const [showQr, setShowQrState] = useState(getShowQr)
  const toggleQr = useCallback(() => {
    setShowQrState((v) => {
      setShowQr(!v)
      return !v
    })
  }, [])
  const playerRef = useRef<HostPlayerHandle>(null)
  const [controlsVisible, setControlsVisible] = useState(true)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [adding, setAdding] = useState(false)
  const closeDrawer = useCallback(() => setAdding(false), [])
  const online = status === 'open'

  // A closed room's token is useless.
  useEffect(() => {
    if (end === 'room_closed' || end === 'room_not_found' || end === 'invalid_host_token') clearHostToken(code)
  }, [end, code])

  const skip = useCallback(() => {
    if (nowPlaying) send('host_skip', { currentItemId: nowPlaying.id })
  }, [nowPlaying, send])

  const togglePause = useCallback(() => {
    if (!nowPlaying) return
    if (paused) playerRef.current?.resume()
    else playerRef.current?.pause()
  }, [nowPlaying, paused])

  const toggleLock = useCallback(() => send('host_lock_queue', { locked: !locked }), [locked, send])

  const restart = useCallback(() => {
    if (nowPlaying) send('host_restart_song', { currentItemId: nowPlaying.id })
  }, [nowPlaying, send])

  // Host-only: copy the public link (the party's tunnel URL) to share it.
  const copyUrl = useCallback(async () => {
    const url = `${publicBase}/`
    const store = useRoomStore.getState()
    try {
      await navigator.clipboard.writeText(url)
      store.pushToast(t.host.copied, 'info')
    } catch {
      store.pushToast(t.host.copyFailed + url, 'info')
    }
  }, [publicBase])

  // Keyboard shortcuts (ignored while typing or while a dialog is open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog || adding || e.ctrlKey || e.metaKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      switch (e.key.toLowerCase()) {
        case 's':
          skip()
          break
        case 'p':
          togglePause()
          break
        case 'l':
          toggleLock()
          break
        case 'h':
          setControlsVisible((v) => !v)
          break
        case 'q':
          toggleQr()
          break
        case 'r':
          restart()
          break
        case 'a':
          if (online) {
            setControlsVisible(true)
            setAdding(true)
          }
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog, adding, online, skip, togglePause, toggleLock, toggleQr, restart])

  if (end) return <EndScreen reason={end} action={end === 'room_closed' || end === 'room_not_found' ? onRestart(t.session.newParty) : undefined} />

  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)_400px] gap-6 overflow-hidden p-6" data-testid="host-page">
      <div className="flex min-h-0 flex-col gap-4">
        <HostPlayer ref={playerRef} send={send} nowPlaying={nowPlaying} queue={queue} timeline={{ positionMs, receivedAt, paused }} volume={volume} />
        <NowPlaying item={nowPlaying} paused={paused} locked={locked} />
        {controlsVisible && (
          <HostControls
            disabled={!online}
            paused={paused}
            locked={locked}
            canSkip={!!nowPlaying}
            onSkip={skip}
            onPauseToggle={togglePause}
            onLockToggle={toggleLock}
            onEnd={() => setDialog({ kind: 'end' })}
            onHide={() => setControlsVisible(false)}
            onAddSong={() => setAdding(true)}
            songLimit={songLimit}
            onSongLimit={(limit) => send('host_set_song_limit', { limit })}
            volume={volume}
            onVolume={setVolume}
            showQr={showQr}
            onToggleQr={toggleQr}
            onRestart={restart}
            onClearQueue={() => setDialog({ kind: 'clear' })}
            acceptVideos={acceptVideos}
            onAcceptVideos={(accept) => send('host_set_accept_videos', { accept })}
            onCopyUrl={copyUrl}
          />
        )}
      </div>

      <aside className="flex min-h-0 flex-col gap-4">
        {(controlsVisible || !online) && (
          <div className="flex justify-end">
            <ConnectionPill status={status} />
          </div>
        )}
        {showQr && <JoinPanel url={`${publicBase}/`} />}
        {controlsVisible && (
          <PeopleList
            users={roster}
            myPublicId={publicId}
            canManage={online}
            onSetModerator={(u, moderator) => send('host_set_moderator', { publicId: u.publicId, moderator })}
          />
        )}
        {controlsVisible && online ? (
          <SortableQueue
            queue={queue}
            onMove={(item, toIndex) => send('host_move_song', { itemId: item.id, toIndex })}
            onUnpin={(item) => send('host_unpin_song', { itemId: item.id })}
            onRemove={(item) => send('host_remove_song', { itemId: item.id })}
            onBan={(item) => setDialog({ kind: 'ban', item })}
          />
        ) : (
          <UpNext queue={queue} showControls={false} onRemove={() => {}} onBan={() => {}} />
        )}
      </aside>

      {dialog?.kind === 'end' && (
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
      {dialog?.kind === 'clear' && (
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
      {dialog?.kind === 'ban' && dialog.item.addedBy && (
        <ConfirmDialog
          title={t.host.confirmBanTitle(displayName(dialog.item.addedBy.nickname, t.host.anonymous))}
          body={t.host.confirmBanBody}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            const publicId = dialog.item.addedBy?.publicId
            setDialog(null)
            if (publicId) send('host_ban_guest', { publicId })
          }}
        />
      )}
      {adding && controlsVisible && online && <AddSongDrawer send={send} queue={queue} nowPlaying={nowPlaying} onClose={closeDrawer} />}
      <Toasts />
    </div>
  )
}
