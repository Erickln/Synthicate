import { useEffect, useRef, type ReactNode } from 'react'
import { t } from '../i18n/en'
import type { ConnStatus } from '../lib/socket'
import { useRoomStore } from '../stores/roomStore'
import type { EndReason } from '../types/ws'
import { Backdrop } from './ui/overlay'

export function ConnectionPill({ status }: { status: ConnStatus }) {
  const color =
    status === 'open' ? 'bg-ok' : status === 'closed' ? 'bg-muted' : 'bg-warn animate-pulse'
  return (
    <span className="glass inline-flex shrink-0 items-center gap-2 rounded-full px-3 py-1.5 text-sm text-muted" data-testid="conn-status" data-status={status}>
      <span className={`h-2 w-2 rounded-full ${color}`} />
      <span className={status === 'open' ? 'hidden sm:inline' : ''}>{t.connection[status]}</span>
    </span>
  )
}

const TOAST_MS = 4500

export function Toasts() {
  const toasts = useRoomStore((s) => s.toasts)
  const dismiss = useRoomStore((s) => s.dismissToast)
  // One timer per toast, started when it first shows (a new toast no longer restarts the others').
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const live = new Set(toasts.map((x) => x.id))
    for (const [id, timer] of timers.current) {
      if (!live.has(id)) {
        clearTimeout(timer)
        timers.current.delete(id)
      }
    }
    for (const x of toasts) {
      if (!timers.current.has(x.id)) timers.current.set(x.id, setTimeout(() => dismiss(x.id), TOAST_MS))
    }
  }, [toasts, dismiss])
  useEffect(() => {
    const map = timers.current
    return () => {
      map.forEach(clearTimeout)
      map.clear()
    }
  }, [])
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4" aria-live="polite">
      {toasts.map((x) => (
        <button
          key={x.id}
          onClick={() => dismiss(x.id)}
          className={`pointer-events-auto max-w-md animate-pop-in rounded-2xl px-5 py-3 text-left text-sm font-medium shadow-2xl ${
            x.kind === 'error' ? 'bg-accent-grad text-white' : 'glass-strong text-ink'
          }`}
        >
          {x.text}
        </button>
      ))}
    </div>
  )
}

export function EndScreen({ reason, note, action }: { reason: EndReason; note?: string; action?: ReactNode }) {
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 p-8 text-center" data-testid="end-screen" data-reason={reason}>
      <Backdrop art={undefined} />
      <Brand className="mb-2 text-2xl" />
      <h1 className="text-3xl font-bold">{t.end.title[reason]}</h1>
      <p className="max-w-md text-muted">{t.end.hint[reason]}</p>
      {note && (
        <p className="max-w-md text-sm text-muted" data-testid="end-note">
          {note}
        </p>
      )}
      {action}
    </main>
  )
}

export function WaitingScreen({ title, hint }: { title: string; hint?: string }) {
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 p-8 text-center" data-testid="waiting-screen">
      <Backdrop art={undefined} />
      <Brand className="mb-2 text-2xl" />
      <div className="h-10 w-10 animate-spin rounded-full border-4 border-line border-t-accent" />
      <h1 className="text-2xl font-bold">{title}</h1>
      {hint && <p className="max-w-md text-muted">{hint}</p>}
    </main>
  )
}

export function ConfirmDialog({
  title,
  body,
  onConfirm,
  onCancel,
}: {
  title: string
  body: ReactNode
  onConfirm: () => void
  onCancel: () => void
}) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    confirmRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" data-testid="confirm-dialog">
      <div className="glass-strong w-full max-w-sm animate-pop-in rounded-3xl p-6 shadow-2xl">
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="mt-2 text-muted">{body}</p>
        <div className="mt-6 flex justify-end gap-3">
          <button onClick={onCancel} className="min-h-11 rounded-2xl px-4 text-muted hover:bg-surface-2">
            {t.host.cancel}
          </button>
          <button ref={confirmRef} onClick={onConfirm} className="min-h-11 rounded-2xl bg-accent-grad px-5 font-semibold text-white hover:brightness-110">
            {t.host.confirm}
          </button>
        </div>
      </div>
    </div>
  )
}

/** The Synthicate wordmark. */
export function Brand({ className = 'text-xl' }: { className?: string }) {
  return (
    <span className={`shrink-0 font-black tracking-tight ${className}`}>
      Synthi<span className="bg-accent-grad bg-clip-text text-transparent">cate</span>
    </span>
  )
}
