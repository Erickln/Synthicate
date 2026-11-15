import type { ReactNode } from 'react'
import { useEscape } from '../../hooks/useEscape'
import { t } from '../../i18n/en'
import { largeArt } from '../../lib/format'
import { CloseIcon } from '../icons'

/**
 * Full-page blurred album art of the current song, under a dark gradient. Keyed by the image so a
 * new song fades in. Pure decoration: pointer-events off, hidden from assistive tech.
 */
export function Backdrop({ art }: { art: string | undefined }) {
  const src = largeArt(art)
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-bg" aria-hidden data-testid="backdrop">
      {src && (
        <img
          key={src}
          src={src}
          alt=""
          className="absolute inset-0 h-full w-full scale-125 animate-fade-in object-cover opacity-60 blur-[90px] saturate-150"
        />
      )}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgb(240_48_111/0.18),transparent_55%),radial-gradient(ellipse_at_bottom_right,rgb(139_92_246/0.16),transparent_55%)]" />
      <div className="absolute inset-0 bg-gradient-to-b from-bg/20 via-bg/50 to-bg/85" />
    </div>
  )
}

/** Centered dialog with a title bar. Escape or a click outside closes it. */
export function Modal({
  title,
  onClose,
  children,
  testid,
  className = 'max-w-2xl',
  ...data
}: {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  testid: string
  className?: string
} & Record<`data-${string}`, string | number | boolean | undefined>) {
  useEscape(onClose)
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        className={`glass-strong flex max-h-[calc(100dvh-2rem)] w-full animate-pop-in flex-col overflow-hidden rounded-3xl shadow-2xl ${className}`}
        data-testid={testid}
        {...data}
      >
        <div className="flex items-center justify-between gap-3 border-b border-line/60 px-6 py-4">
          <h2 className="flex items-center gap-2 text-xl font-bold">{title}</h2>
          <CloseButton onClick={onClose} />
        </div>
        <div className="min-h-0 overflow-y-auto p-6">{children}</div>
      </div>
    </div>
  )
}

/** Slide-out panel from the right edge. Escape or a click outside closes it. */
export function Drawer({ title, onClose, children, testid }: { title: ReactNode; onClose: () => void; children: ReactNode; testid: string }) {
  useEscape(onClose)
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/40" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        className="glass-strong flex h-full w-[min(380px,92vw)] animate-slide-in flex-col rounded-l-3xl shadow-2xl"
        data-testid={testid}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4">
          <h2 className="flex items-center gap-2 text-lg font-bold">{title}</h2>
          <CloseButton onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-5">{children}</div>
      </aside>
    </div>
  )
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} aria-label={t.host.closeDrawer} className="flex h-10 w-10 items-center justify-center rounded-xl text-muted hover:bg-surface-2 hover:text-ink" data-testid="overlay-close">
      <CloseIcon className="h-5 w-5" />
    </button>
  )
}

/** Pill-shaped toolbar button used in the page headers. */
export function BarButton({
  onClick,
  children,
  testid,
  primary = false,
  disabled = false,
  title,
  ...data
}: {
  onClick: () => void
  children: ReactNode
  testid: string
  primary?: boolean
  disabled?: boolean
  title?: string
} & Record<`data-${string}`, string | number | boolean | undefined>) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-2xl px-4 text-sm font-semibold transition disabled:opacity-40 ${
        primary ? 'bg-accent-grad text-white shadow-lg shadow-accent/25 hover:brightness-110' : 'glass text-ink hover:bg-white/10'
      }`}
      data-testid={testid}
      {...data}
    >
      {children}
    </button>
  )
}
