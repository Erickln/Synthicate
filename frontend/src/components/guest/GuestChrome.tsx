import { useState, type FormEvent } from 'react'
import { t } from '../../i18n/en'
import type { ConnStatus } from '../../lib/socket'
import { Brand, ConnectionPill } from '../common'
import { AlertIcon, LockIcon, PencilIcon, SlidersIcon } from '../icons'
import { PeopleButton } from '../PeopleList'
import { BarButton } from '../ui/overlay'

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
      <form onSubmit={submit} className="glass-strong w-full max-w-sm animate-pop-in rounded-3xl p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl">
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
          className="mt-4 w-full rounded-2xl bg-surface-2 px-4 py-3 text-base outline-none focus:ring-2 focus:ring-accent"
        />
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={() => (onCancel ? onCancel() : onDone(''))}
            className="min-h-11 flex-1 rounded-2xl px-4 text-muted hover:bg-surface-2"
            data-testid="nickname-skip"
          >
            {onCancel ? t.host.cancel : t.guest.nicknameSkip}
          </button>
          <button type="submit" className="min-h-11 flex-1 rounded-2xl bg-accent-grad px-4 font-semibold text-white hover:brightness-110" data-testid="nickname-save">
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
  people,
  onPeople,
  onAdmin,
}: {
  status: ConnStatus
  nickname: string
  onRename: () => void
  people: number
  onPeople: () => void
  /** Moderators only: opens their Admin Panel. */
  onAdmin?: () => void
}) {
  return (
    <header className="sticky top-0 z-20 border-b border-white/5 bg-bg/60 backdrop-blur-xl" data-testid="guest-header">
      <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-3 lg:px-6">
        <Brand className="mr-1 text-xl sm:text-2xl" />
        <ConnectionPill status={status} />
        <div className="flex-1" />
        {onAdmin && (
          <BarButton onClick={onAdmin} testid="admin-open" title={t.admin.modTitle}>
            <SlidersIcon className="h-5 w-5" />
            <span className="hidden sm:inline">{t.admin.open}</span>
          </BarButton>
        )}
        <PeopleButton count={people} onClick={onPeople} />
        <button
          onClick={onRename}
          className="glass flex min-h-11 max-w-[40%] items-center gap-2 rounded-2xl px-3 text-sm text-muted hover:bg-white/10 hover:text-ink"
          title={t.guest.changeName}
          data-testid="change-name"
        >
          <span className="truncate">{nickname || t.guest.anonymousYou}</span>
          <PencilIcon className="h-4 w-4 shrink-0" />
        </button>
      </div>
    </header>
  )
}

export function Banners({ hostAway, locked }: { hostAway: boolean; locked: boolean }) {
  if (!hostAway && !locked) return null
  return (
    <div className="flex flex-col gap-2">
      {hostAway && (
        <div className="flex items-start gap-2 rounded-2xl bg-warn/15 px-4 py-3 ring-1 ring-warn/25 text-sm text-warn" role="status" data-testid="banner-host-away">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {t.guest.hostAway}
        </div>
      )}
      {locked && (
        <div className="glass flex items-start gap-2 rounded-2xl px-4 py-3 text-sm text-muted" role="status" data-testid="banner-locked">
          <LockIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {t.guest.locked}
        </div>
      )}
    </div>
  )
}
