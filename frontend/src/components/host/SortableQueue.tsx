import { useState } from 'react'
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { t } from '../../i18n/en'
import { displayName } from '../../lib/format'
import { applyMove } from '../../lib/queueOrder'
import type { QueueItem } from '../../types/ws'
import { KindBadge } from '../media'
import { BanIcon, CloseIcon, GripIcon, PinIcon, StarIcon, VoteIcon } from '../icons'

interface Props {
  queue: QueueItem[]
  onMove: (item: QueueItem, toIndex: number) => void
  onUnpin: (item: QueueItem) => void
  onRemove: (item: QueueItem) => void
  onBan: (item: QueueItem) => void
}

/**
 * The host's full, drag-and-drop queue (shown while controls are visible). Dropping a song pins it
 * to that slot on the server; the list updates optimistically until the next queue_updated.
 */
export function SortableQueue({ queue, onMove, onUnpin, onRemove, onBan }: Props) {
  // Optimistic order, valid only while the server queue is unchanged since the drop.
  const [optimistic, setOptimistic] = useState<{ base: QueueItem[]; items: QueueItem[] } | null>(null)
  const items = optimistic && optimistic.base === queue ? optimistic.items : queue
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  function onDragEnd(e: DragEndEvent) {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const from = items.findIndex((i) => i.id === active.id)
    const to = items.findIndex((i) => i.id === over.id)
    if (from < 0 || to < 0) return
    setOptimistic({ base: queue, items: applyMove(items, from, to) })
    onMove(items[from], to)
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-2xl bg-surface p-5" data-testid="sortable-queue">
      <h2 className="mb-3 text-lg font-semibold uppercase tracking-[0.3em] text-muted">{t.host.upNext}</h2>
      {items.length === 0 ? (
        <p className="m-auto max-w-56 text-center text-lg text-muted" data-testid="queue-empty">
          {t.host.emptyQueue}
        </p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
            <ol className="-mr-2 flex min-h-0 flex-col gap-2 overflow-y-auto pr-2" data-testid="up-next">
              {items.map((item, i) => (
                <SortableRow key={item.id} item={item} index={i} onUnpin={onUnpin} onRemove={onRemove} onBan={onBan} />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
    </section>
  )
}

function SortableRow({
  item,
  index,
  onUnpin,
  onRemove,
  onBan,
}: {
  item: QueueItem
  index: number
  onUnpin: (item: QueueItem) => void
  onRemove: (item: QueueItem) => void
  onBan: (item: QueueItem) => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id })
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex items-center gap-2 rounded-xl px-2 py-2 ${isDragging ? 'z-10 bg-line shadow-2xl' : item.pinned ? 'bg-warn/10 ring-1 ring-warn/40' : 'bg-surface-2/60'}`}
      data-testid="queue-item"
      data-title={item.song.title}
      data-votes={item.votes}
      data-pinned={item.pinned}
      data-autoplay={item.isAutoplay}
      data-by-host={item.byHost}
    >
      <button
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={t.host.controls.drag}
        title={t.host.controls.drag}
        className="flex h-10 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted hover:bg-line hover:text-ink active:cursor-grabbing"
        data-testid="drag-handle"
      >
        <GripIcon className="h-4 w-4" />
      </button>
      <span className="w-5 shrink-0 text-right text-muted">{index + 1}</span>
      {item.song.thumbnail ? (
        <img src={item.song.thumbnail} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" loading="lazy" draggable={false} />
      ) : (
        <div className="h-10 w-10 shrink-0 rounded-md bg-line" />
      )}
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 truncate font-semibold">
          <span className="truncate">{item.song.title}</span>
          <KindBadge song={item.song} />
        </p>
        <p className="flex items-center gap-1.5 truncate text-sm text-muted">
          {item.isAutoplay ? (
            <span className="rounded bg-line px-1.5 py-0.5 text-xs uppercase tracking-wide">{t.host.autoplay}</span>
          ) : (
            <span className="truncate">{displayName(item.addedBy?.nickname, t.host.anonymous)}</span>
          )}
          {item.byHost && <StarIcon className="h-3.5 w-3.5 shrink-0 text-accent-2" />}
        </p>
      </div>
      {item.pinned && (
        <button
          onClick={() => onUnpin(item)}
          className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-warn hover:bg-warn/15"
          title={t.host.controls.unpin}
          data-testid="unpin"
        >
          <PinIcon className="h-3.5 w-3.5" />
          {t.host.controls.unpin}
        </button>
      )}
      {!item.isAutoplay && (
        <span className="flex shrink-0 items-center text-base font-bold text-accent">
          <VoteIcon className="h-4 w-4" />
          {item.votes}
        </span>
      )}
      <button onClick={() => onRemove(item)} aria-label={t.host.controls.remove} title={t.host.controls.remove} className="rounded-md p-1.5 text-muted hover:bg-line hover:text-ink">
        <CloseIcon className="h-4 w-4" />
      </button>
      {item.addedBy && !item.byHost && (
        <button onClick={() => onBan(item)} aria-label={t.host.controls.ban} title={t.host.controls.ban} className="rounded-md p-1.5 text-muted hover:bg-line hover:text-ink">
          <BanIcon className="h-4 w-4" />
        </button>
      )}
    </li>
  )
}
