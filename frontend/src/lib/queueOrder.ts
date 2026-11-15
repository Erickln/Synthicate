// Optimistic queue reordering for the host's drag-and-drop (the server stays authoritative and
// replaces this with the next queue_updated).
import type { QueueItem } from '../types/ws'

/** Moves the item at `from` to `to` and marks it pinned, like the server's MoveItem. */
export function applyMove(queue: QueueItem[], from: number, to: number): QueueItem[] {
  if (from === to || from < 0 || from >= queue.length) return queue
  const target = Math.max(0, Math.min(to, queue.length - 1))
  const next = queue.slice()
  const [moved] = next.splice(from, 1)
  next.splice(target, 0, { ...moved, pinned: true })
  return next
}
