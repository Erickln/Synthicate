import { useCallback, useEffect, useRef, useState } from 'react'
import { AdminPanel } from '../components/AdminPanel'
import { Brand, ConfirmDialog, ConnectionPill, EndScreen, Toasts, WaitingScreen } from '../components/common'
import { HostPlayer, type HostPlayerHandle } from '../components/host/HostPlayer'
import { AddSongDrawer } from '../components/host/AddSongDrawer'
import { JoinPanel } from '../components/host/HostPanels'
import { SortableQueue } from '../components/host/SortableQueue'
import { PlusIcon, SlidersIcon } from '../components/icons'
import { VolumeControl } from '../components/media'
import { PeopleButton, PeopleDrawer } from '../components/PeopleList'
import { NowPlayingInfo } from '../components/ui/Hero'
import { BarButton, Backdrop } from '../components/ui/overlay'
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

type Overlay = 'admin' | 'people' | 'add' | null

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
  // false = clean stream (H): no toolbar, no row buttons, read-only queue.
  const [controlsVisible, setControlsVisible] = useState(true)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [overlay, setOverlay] = useState<Overlay>(null)
  const closeOverlay = useCallback(() => setOverlay(null), [])
  const online = status === 'open'
  const interactive = controlsVisible && online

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

  const confirm = (d: Dialog) => {
    setOverlay(null)
    setDialog(d)
  }

  // Keyboard shortcuts (ignored while typing, or while a dialog, drawer or panel is open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog || overlay || e.ctrlKey || e.metaKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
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
        case 'm':
          setControlsVisible(true)
          setOverlay('admin')
          break
        case 'a':
          if (online) {
            setControlsVisible(true)
            setOverlay('add')
          }
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog, overlay, online, skip, togglePause, toggleLock, toggleQr, restart])

  if (end) return <EndScreen reason={end} action={end === 'room_closed' || end === 'room_not_found' ? onRestart(t.session.newParty) : undefined} />

  return (
    <div className="flex h-full flex-col gap-4 overflow-hidden p-4 lg:p-5" data-testid="host-page" data-clean={!controlsVisible}>
      <Backdrop art={nowPlaying?.song.thumbnail} />

      {(controlsVisible || !online) && (
        <header className="flex shrink-0 flex-wrap items-center gap-2" data-testid="host-toolbar">
          <Brand className="mr-1 text-2xl" />
          <ConnectionPill status={status} />
          <div className="flex-1" />
          {controlsVisible && (
            <>
              <PeopleButton count={roster.length} onClick={() => setOverlay('people')} />
              <BarButton testid="admin-open" onClick={() => setOverlay('admin')} title={t.admin.shortcuts}>
                <SlidersIcon className="h-5 w-5" /> {t.admin.open}
              </BarButton>
              <BarButton testid="ctl-add" primary disabled={!online} onClick={() => setOverlay('add')}>
                <PlusIcon className="h-5 w-5" /> {t.host.controls.addSong}
              </BarButton>
            </>
          )}
        </header>
      )}

      <main className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(380px,32%)] xl:grid-rows-1" data-testid="host-layout">
        {/* Half-width window (md–xl): player and now-playing side by side so the queue keeps room.
            Wide (xl): two columns, the player on top of the now-playing text. */}
        <section className="glass flex min-h-0 flex-col gap-4 rounded-3xl p-3 md:flex-row md:items-center xl:flex-col xl:items-stretch xl:self-start" data-testid="host-hero">
          <div className="mx-auto w-full max-w-[calc(50vh*16/9)] md:mx-0 md:w-[60%] md:max-w-none md:shrink-0 xl:mx-auto xl:w-full xl:max-w-[calc((100vh_-_17rem)*16/9)]">
            <HostPlayer ref={playerRef} send={send} nowPlaying={nowPlaying} queue={queue} timeline={{ positionMs, receivedAt, paused }} volume={volume} />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-4 px-2 pb-1 xl:flex-row xl:flex-wrap xl:items-end xl:gap-x-6 xl:px-3">
            <NowPlayingInfo item={nowPlaying} paused={paused} locked={locked} empty={t.host.nothingPlaying} testid="now-playing" titleTestid="now-title" size="xl" />
            {controlsVisible && <VolumeControl volume={volume} onChange={setVolume} large className="w-full xl:w-64" />}
          </div>
        </section>

        <SortableQueue
          queue={queue}
          interactive={interactive}
          onVote={(item) => send('toggle_vote', { itemId: item.id })}
          onMove={(item, toIndex) => send('host_move_song', { itemId: item.id, toIndex })}
          onUnpin={(item) => send('host_unpin_song', { itemId: item.id })}
          onRemove={(item) => send('host_remove_song', { itemId: item.id })}
          onBan={(item) => confirm({ kind: 'ban', item })}
        />
      </main>

      {showQr && (
        <div className="fixed bottom-5 right-5 z-20 max-w-sm">
          <JoinPanel url={`${publicBase}/`} compact />
        </div>
      )}

      {overlay === 'admin' && (
        <AdminPanel
          onClose={closeOverlay}
          disabled={!online}
          hasSong={!!nowPlaying}
          paused={paused}
          locked={locked}
          songLimit={songLimit}
          onSkip={skip}
          onPauseToggle={togglePause}
          onRestart={restart}
          onLockToggle={toggleLock}
          onSongLimit={(limit) => send('host_set_song_limit', { limit })}
          host={{
            acceptVideos,
            showQr,
            onClearQueue: () => confirm({ kind: 'clear' }),
            onAcceptVideos: (accept) => send('host_set_accept_videos', { accept }),
            onImport: (url) => !!send('host_import_playlist', { url }),
            onToggleQr: toggleQr,
            onCopyUrl: copyUrl,
            onEnd: () => confirm({ kind: 'end' }),
            onCleanStream: () => {
              setOverlay(null)
              setControlsVisible(false)
            },
          }}
        />
      )}
      {overlay === 'people' && (
        <PeopleDrawer
          users={roster}
          myPublicId={publicId}
          canManage={online}
          onSetModerator={(u, moderator) => send('host_set_moderator', { publicId: u.publicId, moderator })}
          onClose={closeOverlay}
        />
      )}
      {overlay === 'add' && controlsVisible && online && <AddSongDrawer send={send} queue={queue} nowPlaying={nowPlaying} onClose={closeOverlay} />}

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
      <Toasts />
    </div>
  )
}
