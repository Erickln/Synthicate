import { useState } from 'react'
import { artSources } from '../../lib/art'
import { largeArt } from '../../lib/format'

/**
 * Full-page blurred album art of the current song, under a dark gradient. Keyed by the image so a
 * new song fades in. Pure decoration: pointer-events off, hidden from assistive tech. A link that
 * fails to load falls back to the video's plain thumbnail, then to just the gradient.
 */
export function Backdrop({ art, videoId }: { art: string | undefined; videoId?: string }) {
  const sources = artSources(largeArt(art), videoId)
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-bg" aria-hidden data-testid="backdrop">
      {sources.length > 0 && <BackdropImage key={sources.join('|')} sources={sources} />}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgb(240_48_111/0.18),transparent_55%),radial-gradient(ellipse_at_bottom_right,rgb(139_92_246/0.16),transparent_55%)]" />
      <div className="absolute inset-0 bg-gradient-to-b from-bg/20 via-bg/50 to-bg/85" />
    </div>
  )
}

function BackdropImage({ sources }: { sources: string[] }) {
  const [i, setI] = useState(0)
  if (i >= sources.length) return null
  return (
    <img
      src={sources[i]}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setI((n) => n + 1)}
      className="absolute inset-0 h-full w-full scale-125 animate-fade-in object-cover opacity-60 blur-[90px] saturate-150"
    />
  )
}
