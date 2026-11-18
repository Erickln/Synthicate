// Album-art sources (pure, unit-tested). Stored thumbnail links can stop working (YouTube signs
// some and the signature expires), so <Art> walks this list on load errors and never shows
// the browser's broken-image icon.

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/

/** The plain thumbnail every public YouTube video has (never expires). */
export const ytThumb = (videoId: string): string => (VIDEO_ID.test(videoId) ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '')

/** Image URLs to try, in order: the stored link, then the video's plain thumbnail. */
export function artSources(url: string | undefined, videoId: string | undefined): string[] {
  const out: string[] = []
  for (const u of [url ?? '', ytThumb(videoId ?? '')]) if (u && !out.includes(u)) out.push(u)
  return out
}
