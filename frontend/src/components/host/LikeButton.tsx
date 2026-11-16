import type { SendFn } from '../../hooks/useRoomConnection'
import { t } from '../../i18n/en'
import { useRoomStore } from '../../stores/roomStore'
import type { QueueItem } from '../../types/ws'
import { HeartIcon } from '../icons'
import { Tip } from '../ui/Tip'

/**
 * Host only: like / unlike the current song on the host's connected YouTube Music account.
 * Hidden unless an account is connected (the server says so with like_status.available).
 */
export function LikeButton({ send, nowPlaying }: { send: SendFn; nowPlaying: QueueItem | null }) {
  const like = useRoomStore((s) => s.like)
  if (!nowPlaying || !like?.available || like.videoId !== nowPlaying.song.videoId) return null
  const label = like.liked ? t.like.unlike : t.like.like
  return (
    <Tip attach text={label}>
      <button
        onClick={() => send('host_like_song', { videoId: nowPlaying.song.videoId, like: !like.liked })}
        aria-pressed={like.liked}
        aria-label={label}
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition active:scale-95 ${like.liked ? 'bg-accent-grad text-white shadow-lg shadow-accent/30' : 'bg-surface-2 text-ink hover:bg-white/15'}`}
        data-testid="like-button"
        data-liked={like.liked}
      >
        <HeartIcon className="h-5 w-5" filled={like.liked} />
      </button>
    </Tip>
  )
}
