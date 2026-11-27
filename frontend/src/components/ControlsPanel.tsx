import { useState, type FormEvent, type ReactNode } from 'react'
import { t } from '../i18n/en'
import { AUTOPLAY_STYLES, SONG_LIMITS, styleNeedsAccount, type AutoplayStyle } from '../types/ws'
import { Tip } from './ui/Tip'
import { CloseIcon, ListIcon, LockIcon, PauseIcon, PlayIcon, RestartIcon, SkipIcon, SlidersIcon, UnlockIcon } from './icons'

/** Controls everyone with power over the party shares (host and moderators). */
export interface CommonControlProps {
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
export interface HostControlProps {
  acceptVideos: boolean
  onClearQueue: () => void
  onAcceptVideos: (accept: boolean) => void
  onImport: (url: string) => boolean
  onEnd: () => void
  /** Replaces the plain playlist-link form (the host's search-or-import box). */
  searchBox?: ReactNode
  autoplayStyle: AutoplayStyle
  onAutoplayStyle: (style: AutoplayStyle) => void
  /** Is a YouTube Music account connected? (labels the styles that need one; unknown = undefined) */
  account?: boolean
  hostAudio: boolean
  onHostAudio: (on: boolean) => void
}

const setting = (compact: boolean) =>
  `flex min-h-11 items-center justify-between rounded-2xl bg-surface-2 font-semibold ${compact ? 'shrink-0 gap-1.5 whitespace-nowrap px-2 text-sm' : 'gap-2 px-3 text-base'}`

/** The Autoplay tooltip: what it does, and each style (with the ones that need the account). */
function styleTip(account: boolean | undefined): string {
  const lines = AUTOPLAY_STYLES.map((st) => `${t.autoplay.styles[st]}${account === false && styleNeedsAccount(st) ? ` ${t.autoplay.needsAccount}` : ''}`)
  return `${t.autoplay.tip} ${lines.join(' · ')}`
}

/**
 * Host & moderator controls, inline under Now Playing (left column). Compact grid so it fits under
 * the player in the host's half-width window. Host buttons use `ctl-*` test ids, moderators `mod-*`.
 */
export function ControlsPanel({
  host,
  title,
  showTitle = true,
  ...c
}: CommonControlProps & { host?: HostControlProps; title?: string; /** false: heading only for screen readers (saves height) */ showTitle?: boolean }) {
  const id = (name: string) => `${host ? 'ctl' : 'mod'}-${name}`
  const [playlistUrl, setPlaylistUrl] = useState('')
  const importPlaylist = (e: FormEvent) => {
    e.preventDefault()
    if (host && playlistUrl.trim() && host.onImport(playlistUrl.trim())) setPlaylistUrl('')
  }
  const noSong = c.disabled || !c.hasSong

  return (
    <section className="glass flex flex-col gap-2.5 rounded-3xl p-3" data-testid="controls-panel" data-role={host ? 'host' : 'moderator'}>
      <h2 className={showTitle ? 'flex items-center gap-2 px-1 text-xs font-bold uppercase tracking-[0.25em] text-muted' : 'sr-only'}>
        <SlidersIcon className="h-4 w-4 text-accent-2" />
        {title ?? (host ? t.admin.title : t.admin.modTitle)}
      </h2>

      <div className={`grid grid-cols-2 gap-2 ${host ? 'sm:grid-cols-3' : 'sm:grid-cols-4'}`}>
        <Btn testid={id('skip')} disabled={noSong} onClick={c.onSkip}>
          <SkipIcon className="h-4 w-4" /> {t.host.controls.skip}
        </Btn>
        <Btn testid={id('pause')} disabled={noSong} onClick={c.onPauseToggle}>
          {c.paused ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />}
          {c.paused ? t.host.controls.resume : t.host.controls.pause}
        </Btn>
        <Btn testid={id('restart')} disabled={noSong} onClick={c.onRestart}>
          <RestartIcon className="h-4 w-4" /> {t.admin.restartShort}
        </Btn>
        <Btn testid={id('lock')} disabled={c.disabled} onClick={c.onLockToggle} active={c.locked}>
          {c.locked ? <UnlockIcon className="h-4 w-4" /> : <LockIcon className="h-4 w-4" />}
          {c.locked ? t.admin.unlockShort : t.admin.lockShort}
        </Btn>
        {host && (
          <>
            <Btn testid="ctl-clear" disabled={c.disabled} onClick={host.onClearQueue} danger>
              <CloseIcon className="h-4 w-4" /> {t.admin.clearShort}
            </Btn>
            <Btn testid="ctl-end" disabled={c.disabled} onClick={host.onEnd} danger>
              <CloseIcon className="h-4 w-4" /> {t.host.controls.endParty}
            </Btn>
          </>
        )}
      </div>

      {/* Settings. The host's four fit one compact row (the 1050x900 window has no height to
          spare); tooltips carry the full explanations. */}
      <div className={host ? 'flex flex-wrap gap-1.5' : 'grid gap-2 sm:grid-cols-2'}>
        <Tip attach text={t.host.controls.songLimit}>
          <label className={setting(!!host)}>
            {host ? t.settings.perPerson : t.host.controls.songLimit}
            <select
              value={c.songLimit}
              disabled={c.disabled}
              onChange={(e) => c.onSongLimit(Number(e.target.value))}
              className={`rounded-xl bg-white/10 py-1 font-bold outline-none focus:ring-2 focus:ring-accent ${host ? 'px-1' : 'px-2'}`}
              data-testid={id('song-limit')}
            >
              {SONG_LIMITS.map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? t.host.controls.unlimited : n}
                </option>
              ))}
            </select>
          </label>
        </Tip>
        {host && (
          <Tip attach text={styleTip(host.account)}>
            <label className={`${setting(true)} flex-1`}>
              {t.autoplay.label}
              <select
                value={host.autoplayStyle}
                disabled={c.disabled}
                onChange={(e) => host.onAutoplayStyle(e.target.value as AutoplayStyle)}
                className="min-w-0 flex-1 rounded-xl bg-white/10 px-1 py-1 font-bold outline-none focus:ring-2 focus:ring-accent [&>option]:bg-surface"
                data-testid="ctl-autoplay-style"
              >
                {AUTOPLAY_STYLES.map((st) => (
                  <option key={st} value={st} disabled={host.account === false && styleNeedsAccount(st)}>
                    {t.autoplay.short[st]}
                  </option>
                ))}
              </select>
            </label>
          </Tip>
        )}
        {host && (
          <Tip attach text={t.hostAudio.tip}>
            <label className={`${setting(true)} cursor-pointer`}>
              {t.settings.hostAudio}
              <input
                type="checkbox"
                checked={host.hostAudio}
                disabled={c.disabled}
                onChange={(e) => host.onHostAudio(e.target.checked)}
                className="h-5 w-5 shrink-0 accent-accent"
                data-testid="ctl-host-audio"
              />
            </label>
          </Tip>
        )}
        {host && (
          <Tip attach text={t.host.controls.acceptVideos}>
            <label className={`${setting(true)} cursor-pointer`}>
              {t.settings.videos}
              <input
                type="checkbox"
                checked={host.acceptVideos}
                disabled={c.disabled}
                onChange={(e) => host.onAcceptVideos(e.target.checked)}
                className="h-5 w-5 shrink-0 accent-accent"
                data-testid="ctl-accept-videos"
              />
            </label>
          </Tip>
        )}
      </div>

      {host?.searchBox}
      {host && !host.searchBox && (
        <form onSubmit={importPlaylist} className="flex gap-2" data-testid="import-form" title={t.queue.importNote}>
          <input
            value={playlistUrl}
            onChange={(e) => setPlaylistUrl(e.target.value)}
            placeholder={t.host.importPlaceholder}
            aria-label={t.host.importTitle}
            className="min-h-11 min-w-0 flex-1 rounded-2xl bg-surface-2 px-3 text-base outline-none placeholder:text-muted focus:ring-2 focus:ring-accent"
            data-testid="import-url"
          />
          <button
            type="submit"
            disabled={c.disabled}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-2xl bg-accent-grad px-5 text-base font-semibold text-white hover:brightness-110 disabled:opacity-40"
            data-testid="import-submit"
          >
            <ListIcon className="h-4 w-4" /> {t.host.importButton}
          </button>
        </form>
      )}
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
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl px-3 text-base font-semibold whitespace-nowrap transition disabled:opacity-40 [&_svg]:h-5 [&_svg]:w-5 ${
        danger ? 'bg-accent/15 text-accent-2 hover:bg-accent/25' : active ? 'bg-white/15 text-ink ring-1 ring-white/20' : 'bg-surface-2 text-ink hover:bg-white/12'
      }`}
      data-testid={testid}
    >
      {children}
    </button>
  )
}
