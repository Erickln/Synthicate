import { useCallback, useEffect, useRef, useState } from 'react'
import { ControlsPanel } from '../components/ControlsPanel'
import { ConfirmDialog, ConnectionPill, EndScreen, Toasts, WaitingScreen } from '../components/common'
import { LyricsDock } from '../components/LyricsDock'
import { LikeButton } from '../components/host/LikeButton'
import { ChaosMenu, EffectsMenu, GitHubButton, LogoButton, PartyLinkChip } from '../components/TopBar'
import { SplitPane } from '../components/ui/SplitPane'
import { ChaosLayer } from '../effects/chaos/ChaosLayer'
import { EffectsLayer } from '../effects/EffectsLayer'
import { HostPlayer, type HostPlayerHandle } from '../components/host/HostPlayer'
import { HOST_SEARCH_ID, HostSearchBox } from '../components/host/HostSearchBox'
import { JoinPanel } from '../components/host/HostPanels'
import { SortableQueue } from '../components/host/SortableQueue'
import { CrossfadeControl, VolumeControl } from '../components/media'
import { PeoplePanel } from '../components/PeopleList'
import { NowPlayingInfo } from '../components/ui/Hero'
import { Backdrop } from '../components/ui/overlay'
import { PlayedList } from '../components/ui/PlayedList'
import { usePublicUrl } from '../hooks/usePublicUrl'
import { useCrossfade } from '../hooks/useCrossfade'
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
  const { status, queue, nowPlaying, history, autoplayStyle, hostAudioOnly, like, paused, positionMs, receivedAt, locked, songLimit, acceptVideos, roster, publicId, end } = useRoomStore()
  const [volume, setVolume] = useLocalVolume()
  const [crossfade, setCrossfade] = useCrossfade()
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
  const online = status === 'open'
  const interactive = controlsVisible && online

  // The connected YouTube Music login expired: say so once (likes and personal autoplay stop).
  const loginExpired = useRoomStore((st) => st.like?.expired === true)
  useEffect(() => {
    if (loginExpired) useRoomStore.getState().pushToast(t.login.expired, 'error')
  }, [loginExpired])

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

  const confirm = (d: Dialog) => setDialog(d)

  // Keyboard shortcuts (ignored while typing, or while a dialog or the drawer is open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog || e.ctrlKey || e.metaKey || e.altKey) return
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
        case 'a':
          if (online) {
            setControlsVisible(true)
            setTimeout(() => document.getElementById(HOST_SEARCH_ID)?.focus(), 0)
          }
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog, online, skip, togglePause, toggleLock, toggleQr, restart])

  if (end) return <EndScreen reason={end} action={end === 'room_closed' || end === 'room_not_found' ? onRestart(t.session.newParty) : undefined} />

  return (
    <div className="flex h-full flex-col gap-4 overflow-hidden p-4 lg:p-5" data-testid="host-page" data-clean={!controlsVisible}>
      <Backdrop art={nowPlaying?.song.thumbnail} videoId={nowPlaying?.song.videoId} />

      {(controlsVisible || !online) && (
        <header className="flex shrink-0 flex-wrap items-center gap-2" data-testid="host-toolbar">
          <LogoButton />
          <ConnectionPill status={status} />
          {controlsVisible && <PartyLinkChip url={`${publicBase}/`} qr={{ shown: showQr, onToggle: toggleQr }} />}
          <div className="flex-1" />
          {controlsVisible && (
            <>
              <ChaosMenu />
              <EffectsMenu />
              <GitHubButton />
            </>
          )}
        </header>
      )}

      {/* Two resizable columns (drag the wall), sized for the host's half-width ~10.5:9 window
          (1050×900 up to half of a 3440×1440 ultra-wide). Left: Now Playing + host controls.
          Right: the queue (grows) over the people list. */}
      <SplitPane
        storageKey="syn.split.host"
        defaultPct={58}
        minWidth={768}
        className="min-h-0 flex-1"
        stackedClassName="flex min-h-0 flex-col gap-4 overflow-y-auto"
        testid="host-layout"
        left={
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto" data-testid="host-left">
          <section className="glass flex flex-col gap-2.5 rounded-3xl p-3" data-testid="host-hero">
            <div className="mx-auto w-full max-w-[calc((100vh_-_26rem)*16/9)] min-w-0">
              <HostPlayer ref={playerRef} send={send} nowPlaying={nowPlaying} queue={queue} timeline={{ positionMs, receivedAt, paused }} volume={volume} crossfade={crossfade} />
            </div>
            <div className="flex flex-col gap-2.5 px-2">
              <NowPlayingInfo
                item={nowPlaying}
                paused={paused}
                locked={locked}
                empty={t.host.nothingPlaying}
                testid="now-playing"
                titleTestid="now-title"
                size="md"
                aside={controlsVisible && <LikeButton send={send} nowPlaying={nowPlaying} />}
              />
              {controlsVisible && (
                <div className="flex flex-col gap-2">
                  <VolumeControl volume={volume} onChange={setVolume} large className="w-full" />
                  <CrossfadeControl seconds={crossfade} onChange={setCrossfade} tip={t.media.crossfadeTipHost} />
                </div>
              )}
            </div>
          </section>

          {controlsVisible && (
            <ControlsPanel
              showTitle={false}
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
                onClearQueue: () => confirm({ kind: 'clear' }),
                onAcceptVideos: (accept) => send('host_set_accept_videos', { accept }),
                onImport: (url) => !!send('host_import_playlist', { url }),
                onEnd: () => confirm({ kind: 'end' }),
                searchBox: <HostSearchBox send={send} queue={queue} nowPlaying={nowPlaying} disabled={!online} />,
                autoplayStyle,
                onAutoplayStyle: (style) => send('host_set_autoplay_style', { style }),
                account: like ? like.available : undefined,
                hostAudio: hostAudioOnly,
                onHostAudio: (on) => send('host_set_host_audio', { on }),
              }}
            />
          )}
        </div>
        }
        right={
        <div className="flex min-h-0 flex-col gap-4" data-testid="host-right">
          {showQr && <JoinPanel url={`${publicBase}/`} compact />}
          <LyricsDock showToggle={controlsVisible} />
          {controlsVisible && (
            <PlayedList
              history={history}
              queue={queue}
              nowPlaying={nowPlaying}
              onAdd={(song) => send('add_song', { song })}
              onPlayNow={(song) => send('host_play_song', { videoId: song.videoId })}
            />
          )}
          <SortableQueue
            queue={queue}
            interactive={interactive}
            onVote={(item) => send('toggle_vote', { itemId: item.id })}
            onPlayNow={(item) => send('host_play_now', { itemId: item.id })}
            onMove={(item, toIndex) => send('host_move_song', { itemId: item.id, toIndex })}
            onUnpin={(item) => send('host_unpin_song', { itemId: item.id })}
            onRemove={(item) => send('host_remove_song', { itemId: item.id })}
            onBan={(item) => confirm({ kind: 'ban', item })}
          />
          <PeoplePanel
            users={roster}
            myPublicId={publicId}
            canManage={interactive}
            onSetModerator={(u, moderator) => send('host_set_moderator', { publicId: u.publicId, moderator })}
          />
        </div>
        }
      />
      <EffectsLayer />
      <ChaosLayer />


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
