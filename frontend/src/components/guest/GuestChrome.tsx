import { useState, type FormEvent } from 'react'
import { t } from '../../i18n/en'
import { displayName } from '../../lib/format'
import type { ConnStatus } from '../../lib/socket'
import type { QueueItem } from '../../types/ws'
import { ConnectionPill } from '../common'
import { AlertIcon, LockIcon, PauseIcon, PencilIcon, PlayIcon } from '../icons'
import { HostBadges } from './QueueList'
import { KindBadge } from '../media'

export function NicknamePrompt({
  initial,
  onDone,
  onCancel,
}: {
  initial: string
  onDone: (nickname: string) => void
  onCancel?: () => void
}) {
  const [value, setValue] = useState(initial)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    onDone(value.trim())
  }
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 p-4 sm:items-center" role="dialog" aria-modal="true" data-testid="nickname-prompt">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-surface p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl">
        <h2 className="text-xl font-semibold">{t.guest.nicknameTitle}</h2>
        <p className="mt-1 text-sm text-muted">{t.guest.nicknameHint}</p>
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value.slice(0, 24))}
          placeholder={t.guest.nicknamePlaceholder}
          maxLength={24}
          enterKeyHint="go"
          data-testid="nickname-input"
          className="mt-4 w-full rounded-xl bg-surface-2 px-4 py-3 text-base outline-none focus:ring-2 focus:ring-accent"
        />
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={() => (onCancel ? onCancel() : onDone(''))}
            className="min-h-11 flex-1 rounded-xl px-4 text-muted hover:bg-surface-2"
            data-testid="nickname-skip"
          >
            {onCancel ? t.host.cancel : t.guest.nicknameSkip}
          </button>
          <button type="submit" className="min-h-11 flex-1 rounded-xl bg-accent px-4 font-semibold text-white hover:bg-accent-2" data-testid="nickname-save">
            {t.guest.nicknameSave}
          </button>
        </div>
      </form>
    </div>
  )
}

export function GuestHeader({
  status,
  nickname,
  onRename,
}: {
  status: ConnStatus
  nickname: string
  onRename: () => void
}) {
  return (
    <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-bg/90 px-4 py-3 backdrop-blur" data-testid="guest-header">
      <span className="text-xl font-black tracking-tight">
        Democra<span className="text-accent">Jam</span>
      </span>
      <ConnectionPill status={status} />
      <button onClick={onRename} className="ml-auto flex min-h-11 max-w-[45%] items-center gap-2 rounded-xl px-3 text-sm text-muted hover:bg-surface-2" title={t.guest.changeName} data-testid="change-name">
        <span className="truncate">{nickname || t.guest.anonymousYou}</span>
        <PencilIcon className="h-4 w-4 shrink-0" />
      </button>
    </header>
  )
}

export function Banners({ hostAway, locked }: { hostAway: boolean; locked: boolean }) {
  if (!hostAway && !locked) return null
  return (
    <div className="flex flex-col gap-2">
      {hostAway && (
        <div className="flex items-start gap-2 rounded-xl bg-warn/15 px-4 py-3 text-sm text-warn" role="status" data-testid="banner-host-away">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {t.guest.hostAway}
        </div>
      )}
      {locked && (
        <div className="flex items-start gap-2 rounded-xl bg-surface-2 px-4 py-3 text-sm text-muted" role="status" data-testid="banner-locked">
          <LockIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {t.guest.locked}
        </div>
      )}
    </div>
  )
}

export function NowPlayingCard({ item, paused, queued, compact }: { item: QueueItem | null; paused: boolean; queued: number; compact?: boolean }) {
  return (
    <section className="flex items-center gap-4 px-1" data-testid="guest-now-playing">
      {!compact &&
        (item?.song.thumbnail ? (
          <img src={item.song.thumbnail} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
        ) : (
          <div className="h-16 w-16 shrink-0 rounded-lg bg-surface-2" />
        ))}
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold uppercase tracking-widest text-accent">{t.guest.nowPlaying}</p>
        {item ? (
          <>
            <p className="flex items-center gap-2 truncate text-lg font-bold">
              <span className="truncate" data-testid="guest-now-title">
                {item.song.title}
              </span>
              <KindBadge song={item.song} />
            </p>
            <p className="truncate text-sm text-muted">
              {item.song.artist} ·{' '}
              {item.isAutoplay
                ? t.guest.autoplay
                : t.guest.requestedBy(item.addedByMe ? t.guest.you : displayName(item.addedBy?.nickname, t.guest.aGuest))}
            </p>
            <HostBadges item={item} />
          </>
        ) : (
          <p className="text-sm text-muted">{queued > 0 ? t.guest.waitingForHost : t.guest.nothingPlaying}</p>
        )}
      </div>
      {item && (
        <span className="shrink-0 text-accent" title={paused ? t.guest.paused : undefined}>
          {paused ? <PauseIcon className="h-6 w-6" /> : <PlayIcon className="h-6 w-6" />}
        </span>
      )}
    </section>
  )
}
