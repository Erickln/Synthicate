import { useState } from 'react'
import { artSources } from '../../lib/art'

/**
 * Album art that never shows a broken image: on a load error it tries the video's plain YouTube
 * thumbnail, then a ♪ tile. Keyed by source list so a new song starts again from its own link.
 */
export function Art({ src, videoId, className = '', lazy = true, draggable }: { src: string | undefined; videoId: string | undefined; className?: string; lazy?: boolean; draggable?: boolean }) {
  const sources = artSources(src, videoId)
  return <ArtImage key={sources.join('|')} sources={sources} className={className} lazy={lazy} draggable={draggable} />
}

function ArtImage({ sources, className, lazy, draggable }: { sources: string[]; className: string; lazy: boolean; draggable?: boolean }) {
  const [i, setI] = useState(0)
  if (i >= sources.length) {
    return (
      <div className={`flex items-center justify-center bg-surface-2 text-muted ${className}`} data-testid="art-fallback" aria-hidden>
        ♪
      </div>
    )
  }
  return (
    <img
      src={sources[i]}
      alt=""
      className={className}
      loading={lazy ? 'lazy' : undefined}
      draggable={draggable}
      referrerPolicy="no-referrer"
      onError={() => setI((n) => n + 1)}
      data-testid="art"
      data-fallback={i > 0}
    />
  )
}
