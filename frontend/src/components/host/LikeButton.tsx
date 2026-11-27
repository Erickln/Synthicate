import type { SendFn } from '../../hooks/useRoomConnection'
import { t } from '../../i18n/en'
import { useRoomStore } from '../../stores/roomStore'
import type { QueueItem, Rating } from '../../types/ws'
import { HeartIcon, ThumbDownIcon } from '../icons'
import { Tip } from '../ui/Tip'

/**
 * Host only: like or dislike the current song on the host's connected YouTube Music account (the
 * two are exclusive; clicking the active one clears it). A dislike also skips the song and keeps
 * autoplay from ever picking it again this party. Hidden unless an account is connected.
 */
export function LikeButton({ send, nowPlaying }: { send: SendFn; nowPlaying: QueueItem | null }) {
  const like = useRoomStore((s) => s.like)
  if (!nowPlaying || !like?.available || like.videoId !== nowPlaying.song.videoId) return null
  const videoId = nowPlaying.song.videoId
  const rate = (rating: Rating) => send('host_rate_song', { videoId, rating })
  const btn = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition active:scale-95'
  const liked = like.liked
  const disliked = !!like.disliked
  return (
    <div className="flex shrink-0 gap-1.5" data-testid="rate-buttons">
      <Tip attach text={liked ? t.like.unlike : t.like.like}>
        <button
          onClick={() => rate(liked ? 'none' : 'like')}
          aria-pressed={liked}
          aria-label={liked ? t.like.unlike : t.like.like}
          className={`${btn} ${liked ? 'bg-accent-grad text-white shadow-lg shadow-accent/30' : 'bg-surface-2 text-ink hover:bg-white/15'}`}
          data-testid="like-button"
          data-liked={liked}
        >
          <HeartIcon className="h-5 w-5" filled={liked} />
        </button>
      </Tip>
      <Tip attach text={disliked ? t.like.undislike : t.like.dislike}>
        <button
          onClick={() => rate(disliked ? 'none' : 'dislike')}
          aria-pressed={disliked}
          aria-label={disliked ? t.like.undislike : t.like.dislike}
          className={`${btn} ${disliked ? 'bg-white/25 text-ink' : 'bg-surface-2 text-ink hover:bg-white/15'}`}
          data-testid="dislike-button"
          data-disliked={disliked}
        >
          <ThumbDownIcon className="h-5 w-5" filled={disliked} />
        </button>
      </Tip>
    </div>
  )
}
