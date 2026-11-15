import { useState, type FormEvent, type ReactNode } from 'react'
import { t } from '../i18n/en'
import { SONG_LIMITS } from '../types/ws'
import { CloseIcon, CopyIcon, ListIcon, LockIcon, PauseIcon, PlayIcon, QrIcon, RestartIcon, SkipIcon, SlidersIcon, UnlockIcon } from './icons'
import { Modal } from './ui/overlay'

/** Controls everyone with power over the party shares (host and moderators). */
export interface CommonAdminProps {
  disabled: boolean
  hasSong: boolean
  paused: boolean
  locked: boolean
  songLimit: number
  onSkip: () => void
  onPauseToggle: () => void
  onRestart: () => void
  onLockToggle: () => void
  onSongLimit: (limit: number) => void
}

/** Host-only controls; moderators never get these (the server rejects them too). */
export interface HostAdminProps {
  acceptVideos: boolean
  showQr: boolean
  onClearQueue: () => void
  onAcceptVideos: (accept: boolean) => void
  onImport: (url: string) => boolean
  onToggleQr: () => void
  onCopyUrl: () => void
  onEnd: () => void
  onCleanStream: () => void
}

/**
 * The Admin Panel: every host/moderator control grouped in one modal, so the streamed page and the
 * guests' page stay clean. Host buttons use the `ctl-*` test ids, moderator ones `mod-*`.
 */
export function AdminPanel({ onClose, host, ...c }: CommonAdminProps & { onClose: () => void; host?: HostAdminProps }) {
  const id = (name: string) => `${host ? 'ctl' : 'mod'}-${name}`
  const [playlistUrl, setPlaylistUrl] = useState('')
  const importPlaylist = (e: FormEvent) => {
    e.preventDefault()
    if (host && playlistUrl.trim() && host.onImport(playlistUrl.trim())) setPlaylistUrl('')
  }
  const noSong = c.disabled || !c.hasSong

  return (
    <Modal
      title={
        <>
          <SlidersIcon className="h-5 w-5 text-accent-2" />
          {host ? t.admin.title : t.admin.modTitle}
        </>
      }
      onClose={onClose}
      testid="admin-panel"
      data-role={host ? 'host' : 'moderator'}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Group title={t.admin.playback}>
          <Btn testid={id('skip')} disabled={noSong} onClick={c.onSkip}>
            <SkipIcon className="h-5 w-5" /> {t.host.controls.skip}
          </Btn>
          <Btn testid={id('pause')} disabled={noSong} onClick={c.onPauseToggle}>
            {c.paused ? <PlayIcon className="h-5 w-5" /> : <PauseIcon className="h-5 w-5" />}
            {c.paused ? t.host.controls.resume : t.host.controls.pause}
          </Btn>
          <Btn testid={id('restart')} disabled={noSong} onClick={c.onRestart}>
            <RestartIcon className="h-5 w-5" /> {t.host.controls.restart}
          </Btn>
        </Group>

        <Group title={t.admin.queue}>
          <Btn testid={id('lock')} disabled={c.disabled} onClick={c.onLockToggle} active={c.locked}>
            {c.locked ? <UnlockIcon className="h-5 w-5" /> : <LockIcon className="h-5 w-5" />}
            {c.locked ? t.host.controls.unlock : t.host.controls.lock}
          </Btn>
          {host && (
            <Btn testid="ctl-clear" disabled={c.disabled} onClick={host.onClearQueue} danger>
              <CloseIcon className="h-5 w-5" /> {t.host.controls.clearQueue}
            </Btn>
          )}
          <label className="flex min-h-12 items-center justify-between gap-2 rounded-2xl bg-surface-2 px-4 text-sm font-semibold">
            {t.host.controls.songLimit}
            <select
              value={c.songLimit}
              disabled={c.disabled}
              onChange={(e) => c.onSongLimit(Number(e.target.value))}
              className="rounded-xl bg-white/10 px-3 py-1.5 font-bold outline-none focus:ring-2 focus:ring-accent"
              data-testid={id('song-limit')}
            >
              {SONG_LIMITS.map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? t.host.controls.unlimited : n}
                </option>
              ))}
            </select>
          </label>
          {host && (
            <label className="flex min-h-12 cursor-pointer items-center justify-between gap-2 rounded-2xl bg-surface-2 px-4 text-sm font-semibold">
              {t.host.controls.acceptVideos}
              <input
                type="checkbox"
                checked={host.acceptVideos}
                disabled={c.disabled}
                onChange={(e) => host.onAcceptVideos(e.target.checked)}
                className="h-5 w-5 accent-accent"
                data-testid="ctl-accept-videos"
              />
            </label>
          )}
        </Group>

        {host && (
          <>
            <Group title={t.admin.import} wide>
              <form onSubmit={importPlaylist} className="flex flex-col gap-2" data-testid="import-form">
                <label className="text-sm text-muted" htmlFor="playlist-url">
                  {t.host.importTitle}
                </label>
                <div className="flex gap-2">
                  <input
                    id="playlist-url"
                    value={playlistUrl}
                    onChange={(e) => setPlaylistUrl(e.target.value)}
                    placeholder={t.host.importPlaceholder}
                    className="min-h-12 min-w-0 flex-1 rounded-2xl bg-surface-2 px-4 text-base outline-none placeholder:text-muted focus:ring-2 focus:ring-accent"
                    data-testid="import-url"
                  />
                  <button type="submit" disabled={c.disabled} className="inline-flex min-h-12 items-center gap-2 rounded-2xl bg-accent-grad px-5 font-semibold text-white hover:brightness-110 disabled:opacity-40" data-testid="import-submit">
                    <ListIcon className="h-5 w-5" /> {t.host.importButton}
                  </button>
                </div>
                <p className="text-xs text-muted">{t.queue.importNote}</p>
              </form>
            </Group>

            <Group title={t.admin.share}>
              <Btn testid="ctl-qr" onClick={host.onToggleQr} active={host.showQr}>
                <QrIcon className="h-5 w-5" /> {host.showQr ? t.host.hideQr : t.host.showQr}
              </Btn>
              <Btn testid="ctl-copy-url" onClick={host.onCopyUrl}>
                <CopyIcon className="h-5 w-5" /> {t.host.copyUrl}
              </Btn>
            </Group>

            <Group title={t.admin.party}>
              <Btn testid="ctl-clean" onClick={host.onCleanStream}>
                {t.admin.cleanStream}
              </Btn>
              <Btn testid="ctl-end" disabled={c.disabled} onClick={host.onEnd} danger>
                <CloseIcon className="h-5 w-5" /> {t.host.controls.endParty}
              </Btn>
            </Group>
          </>
        )}
      </div>
      {host && (
        <p className="mt-5 text-center text-xs text-muted" data-testid="shortcuts">
          {t.admin.shortcuts}
        </p>
      )}
    </Modal>
  )
}

function Group({ title, wide = false, children }: { title: string; wide?: boolean; children: ReactNode }) {
  return (
    <section className={`flex flex-col gap-2 rounded-3xl bg-white/[0.03] p-4 ring-1 ring-white/5 ${wide ? 'sm:col-span-2' : ''}`}>
      <h3 className="px-1 text-xs font-bold uppercase tracking-[0.25em] text-muted">{title}</h3>
      {children}
    </section>
  )
}

function Btn({
  testid,
  onClick,
  disabled = false,
  active = false,
  danger = false,
  children,
}: {
  testid: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active || undefined}
      className={`inline-flex min-h-12 items-center gap-2.5 rounded-2xl px-4 text-left text-sm font-semibold transition disabled:opacity-40 ${
        danger ? 'bg-accent/15 text-accent-2 hover:bg-accent/25' : active ? 'bg-white/15 text-ink ring-1 ring-white/20' : 'bg-surface-2 text-ink hover:bg-white/12'
      }`}
      data-testid={testid}
    >
      {children}
    </button>
  )
}
