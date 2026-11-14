import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { ConfirmDialog, ConnectionPill, EndScreen, Toasts } from '../components/common'
import { HostPlayer, type HostPlayerHandle } from '../components/host/HostPlayer'
import { HostControls, NowPlaying, RoomCodePanel, UpNext } from '../components/host/HostPanels'
import { usePublicUrl } from '../hooks/usePublicUrl'
import { useRoomConnection } from '../hooks/useRoomConnection'
import { t } from '../i18n/en'
import { isValidRoomCode } from '../lib/api'
import { displayName, joinUrl } from '../lib/format'
import { clearHostToken, getHostToken } from '../lib/identity'
import { useRoomStore } from '../stores/roomStore'
import type { QueueItem } from '../types/ws'

type Dialog = { kind: 'end' } | { kind: 'ban'; item: QueueItem } | null

export default function HostPage() {
  const code = (useParams().code ?? '').toUpperCase()
  const [token] = useState(() => (isValidRoomCode(code) ? getHostToken(code) : null))

  if (!isValidRoomCode(code)) return <EndScreen reason="room_not_found" />
  if (!token) return <EndScreen reason="not_host" />
  return <HostRoom code={code} token={token} />
}

function HostRoom({ code, token }: { code: string; token: string }) {
  const send = useRoomConnection(code, { hostToken: token, nickname: 'Host' })
  const publicBase = usePublicUrl()
  const { status, queue, nowPlaying, paused, locked, end, snapshotHadSong } = useRoomStore()
  const playerRef = useRef<HostPlayerHandle>(null)
  const [controlsVisible, setControlsVisible] = useState(true)
  const [dialog, setDialog] = useState<Dialog>(null)
  const online = status === 'open'

  // A closed room's token is useless; forget it so the landing page stops offering it.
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

  // Keyboard shortcuts (ignored while typing or while a dialog is open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog || e.ctrlKey || e.metaKey || e.altKey) return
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
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog, skip, togglePause, toggleLock])

  if (end) return <EndScreen reason={end} />

  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)_400px] gap-6 overflow-hidden p-6" data-testid="host-page">
      <div className="flex min-h-0 flex-col gap-4">
        <HostPlayer ref={playerRef} send={send} nowPlaying={nowPlaying} queue={queue} serverPaused={paused} snapshotHadSong={snapshotHadSong} />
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
          />
        )}
      </div>

      <aside className="flex min-h-0 flex-col gap-4">
        {(controlsVisible || !online) && (
          <div className="flex justify-end">
            <ConnectionPill status={status} />
          </div>
        )}
        <RoomCodePanel code={code} url={joinUrl(publicBase, code)} />
        <UpNext
          queue={queue}
          showControls={controlsVisible && online}
          onRemove={(item) => send('host_remove_song', { itemId: item.id })}
          onBan={(item) => setDialog({ kind: 'ban', item })}
        />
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
