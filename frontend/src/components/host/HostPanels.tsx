import { QRCodeSVG } from 'qrcode.react'
import { t } from '../../i18n/en'
import { displayName } from '../../lib/format'
import type { QueueItem } from '../../types/ws'
import { BanIcon, CloseIcon, LockIcon, PauseIcon, PinIcon, PlayIcon, PlusIcon, QrIcon, SkipIcon, StarIcon, UnlockIcon, VoteIcon } from '../icons'
import { SONG_LIMITS } from '../../types/ws'
import type { VolumeState } from '../../lib/prefs'
import { KindBadge, VolumeControl } from '../media'

const UP_NEXT_LIMIT = 8

export function JoinPanel({ url }: { url: string }) {
  return (
    <section className="flex flex-col items-center gap-4 rounded-2xl bg-surface p-6 text-center" data-testid="join-panel">
      <h2 className="text-lg font-semibold uppercase tracking-[0.3em] text-muted">{t.host.joinTitle}</h2>
      <div className="rounded-xl bg-white p-3">
        <QRCodeSVG value={url} size={220} level="M" data-testid="room-qr" />
      </div>
      <p className="text-sm text-muted">
        {t.host.scanHint}{' '}
        <span className="break-all font-medium text-ink" data-testid="join-url">
          {url.replace(/^https?:\/\//, '')}
        </span>
      </p>
    </section>
  )
}

export function NowPlaying({ item, paused, locked }: { item: QueueItem | null; paused: boolean; locked: boolean }) {
  return (
    <section className="flex min-h-24 items-center gap-5 rounded-2xl bg-surface px-6 py-4" data-testid="now-playing">
      {item ? (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3">
            <span className="text-accent">{paused ? <PauseIcon className="h-7 w-7" /> : <PlayIcon className="h-7 w-7" />}</span>
            <h2 className="truncate text-3xl font-bold" data-testid="now-title">
              {item.song.title}
            </h2>
            <KindBadge song={item.song} />
          </div>
          <p className="mt-1 truncate text-xl text-muted">
            {item.song.artist}
            <span className="mx-2">·</span>
            {item.isAutoplay ? t.host.autoplay : t.host.requestedBy(displayName(item.addedBy?.nickname, t.host.anonymous))}
            {!item.isAutoplay && (
              <>
                <span className="mx-2">·</span>
                {t.host.votes(item.votes)}
              </>
            )}
          </p>
        </div>
      ) : (
        <p className="flex-1 text-2xl text-muted">{t.host.nothingPlaying}</p>
      )}
      <div className="flex flex-col items-end gap-2">
        {paused && item && <Badge tone="warn">{t.host.paused}</Badge>}
        {locked && (
          <Badge tone="muted">
            <LockIcon className="mr-1 inline h-4 w-4 align-[-2px]" />
            {t.host.locked}
          </Badge>
        )}
      </div>
    </section>
  )
}

function Badge({ tone, children }: { tone: 'warn' | 'muted'; children: React.ReactNode }) {
  const cls = tone === 'warn' ? 'bg-warn/20 text-warn' : 'bg-surface-2 text-muted'
  return <span className={`rounded-full px-3 py-1 text-sm font-semibold ${cls}`}>{children}</span>
}

export function UpNext({
  queue,
  showControls,
  onRemove,
  onBan,
}: {
  queue: QueueItem[]
  showControls: boolean
  onRemove: (item: QueueItem) => void
  onBan: (item: QueueItem) => void
}) {
  const shown = queue.slice(0, UP_NEXT_LIMIT)
  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-2xl bg-surface p-5">
      <h2 className="mb-3 text-lg font-semibold uppercase tracking-[0.3em] text-muted">{t.host.upNext}</h2>
      {queue.length === 0 ? (
        <p className="m-auto max-w-56 text-center text-lg text-muted" data-testid="queue-empty">
          {t.host.emptyQueue}
        </p>
      ) : (
        <ol className="flex flex-col gap-2 overflow-hidden" data-testid="up-next">
          {shown.map((item, i) => (
            <li
              key={item.id}
              className="group flex items-center gap-3 rounded-xl bg-surface-2/60 px-3 py-2"
              data-testid="queue-item"
              data-title={item.song.title}
              data-votes={item.votes}
              data-pinned={item.pinned}
              data-autoplay={item.isAutoplay}
              data-by-host={item.byHost}
            >
              <span className="w-5 text-right text-muted">{i + 1}</span>
              {item.song.thumbnail ? (
                <img src={item.song.thumbnail} alt="" className="h-11 w-11 shrink-0 rounded-md object-cover" loading="lazy" />
              ) : (
                <div className="h-11 w-11 shrink-0 rounded-md bg-line" />
              )}
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 truncate font-semibold">
                  <span className="truncate">{item.song.title}</span>
                  <KindBadge song={item.song} />
                </p>
                <p className="truncate text-sm text-muted">
                  {item.isAutoplay ? (
                    <span className="rounded bg-line px-1.5 py-0.5 text-xs uppercase tracking-wide">{t.host.autoplay}</span>
                  ) : (
                    displayName(item.addedBy?.nickname, t.host.anonymous)
                  )}
                  {' · '}
                  {item.song.artist}
                </p>
              </div>
              {item.pinned && <PinIcon className="h-4 w-4 shrink-0 text-warn" />}
              {item.byHost && <StarIcon className="h-4 w-4 shrink-0 text-accent-2" />}
              {!item.isAutoplay && (
                <span className="flex shrink-0 items-center text-lg font-bold text-accent">
                  <VoteIcon className="h-5 w-5" />
                  {item.votes}
                </span>
              )}
              {showControls && (
                <div className="hidden shrink-0 gap-1 group-hover:flex">
                  <IconButton label={t.host.controls.remove} onClick={() => onRemove(item)}>
                    <CloseIcon className="h-4 w-4" />
                  </IconButton>
                  {item.addedBy && (
                    <IconButton label={t.host.controls.ban} onClick={() => onBan(item)}>
                      <BanIcon className="h-4 w-4" />
                    </IconButton>
                  )}
                </div>
              )}
            </li>
          ))}
          {queue.length > UP_NEXT_LIMIT && <li className="px-3 text-sm text-muted">{t.host.moreInQueue(queue.length - UP_NEXT_LIMIT)}</li>}
        </ol>
      )}
    </section>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} title={label} aria-label={label} className="rounded-md p-1.5 text-muted hover:bg-line hover:text-ink">
      {children}
    </button>
  )
}

export function HostControls({
  disabled,
  paused,
  locked,
  canSkip,
  onSkip,
  onPauseToggle,
  onRestart,
  onLockToggle,
  onEnd,
  onHide,
  onAddSong,
  onClearQueue,
  songLimit,
  onSongLimit,
  acceptVideos,
  onAcceptVideos,
  volume,
  onVolume,
  showQr,
  onToggleQr,
  onCopyUrl,
}: {
  disabled: boolean
  paused: boolean
  locked: boolean
  canSkip: boolean
  onSkip: () => void
  onPauseToggle: () => void
  onRestart: () => void
  onLockToggle: () => void
  onEnd: () => void
  onHide: () => void
  onAddSong: () => void
  onClearQueue: () => void
  songLimit: number
  onSongLimit: (limit: number) => void
  acceptVideos: boolean
  onAcceptVideos: (accept: boolean) => void
  volume: VolumeState
  onVolume: (v: VolumeState) => void
  showQr: boolean
  onToggleQr: () => void
  onCopyUrl: () => void
}) {
  const btn = 'inline-flex items-center gap-1.5 rounded-xl bg-surface-2 px-3.5 py-2.5 text-sm font-semibold hover:bg-line disabled:opacity-40'
  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-surface px-5 py-4" data-testid="host-controls">
      <div className="flex flex-wrap items-center gap-2">
        <button className={`${btn} bg-accent text-white hover:bg-accent-2`} disabled={disabled} onClick={onAddSong} data-testid="ctl-add">
          <PlusIcon className="h-4 w-4" /> {t.host.controls.addSong}
        </button>
        <button className={btn} disabled={disabled || !canSkip} onClick={onSkip} data-testid="ctl-skip">
          <SkipIcon className="h-4 w-4" /> {t.host.controls.skip}
        </button>
        <button className={btn} disabled={disabled || !canSkip} onClick={onPauseToggle} data-testid="ctl-pause">
          {paused ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />} {paused ? t.host.controls.resume : t.host.controls.pause}
        </button>
        <button className={btn} disabled={disabled || !canSkip} onClick={onRestart} data-testid="ctl-restart">
          ↺ {t.host.controls.restart}
        </button>
        <button className={btn} disabled={disabled} onClick={onLockToggle} data-testid="ctl-lock">
          {locked ? <UnlockIcon className="h-4 w-4" /> : <LockIcon className="h-4 w-4" />} {locked ? t.host.controls.unlock : t.host.controls.lock}
        </button>
        <button className={btn} disabled={disabled} onClick={onClearQueue} data-testid="ctl-clear">
          <CloseIcon className="h-4 w-4" /> {t.host.controls.clearQueue}
        </button>
        <VolumeControl volume={volume} onChange={onVolume} className="ml-auto w-48" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm font-semibold">
          {t.host.controls.songLimit}
          <select
            value={songLimit}
            disabled={disabled}
            onChange={(e) => onSongLimit(Number(e.target.value))}
            className="rounded-lg bg-line px-2 py-1 font-bold outline-none focus:ring-2 focus:ring-accent"
            data-testid="ctl-song-limit"
          >
            {SONG_LIMITS.map((n) => (
              <option key={n} value={n}>
                {n === 0 ? t.host.controls.unlimited : n}
              </option>
            ))}
          </select>
        </label>
        <label className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={acceptVideos}
            disabled={disabled}
            onChange={(e) => onAcceptVideos(e.target.checked)}
            className="h-4 w-4 accent-accent"
            data-testid="ctl-accept-videos"
          />
          {t.host.controls.acceptVideos}
        </label>
        <button className={btn} onClick={onToggleQr} data-testid="ctl-qr">
          <QrIcon className="h-4 w-4" /> {showQr ? t.host.hideQr : t.host.showQr}
        </button>
        <button className={btn} onClick={onCopyUrl} data-testid="ctl-copy-url">
          ⧉ {t.host.copyUrl}
        </button>
        <button className={`${btn} text-accent-2`} disabled={disabled} onClick={onEnd} data-testid="ctl-end">
          <CloseIcon className="h-4 w-4" /> {t.host.controls.endParty}
        </button>
        <button className="ml-auto rounded-lg px-3 py-2 text-sm text-muted hover:bg-surface-2" onClick={onHide} title={t.host.controls.shortcuts}>
          {t.host.controls.hide} (H)
        </button>
      </div>
    </section>
  )
}
