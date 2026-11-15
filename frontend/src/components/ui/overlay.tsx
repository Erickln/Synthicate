import type { ReactNode } from 'react'
import { largeArt } from '../../lib/format'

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
