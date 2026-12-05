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
import { applyMove } from '../../lib/queueOrder'
import type { QueueItem } from '../../types/ws'
import { BanIcon, CloseIcon, GripIcon, PinIcon, PlayIcon } from '../icons'
import { Tip } from '../ui/Tip'
import { QueueRow, VoteButton, VoteOffButton } from '../ui/queue'

interface Props {
  queue: QueueItem[]
  /** False on the clean stream (H) or while offline: a read-only list. */
  interactive: boolean
  onVote: (item: QueueItem) => void
  onPlayNow: (item: QueueItem) => void
  onMove: (item: QueueItem, toIndex: number) => void
  onUnpin: (item: QueueItem) => void
  onRemove: (item: QueueItem) => void
  onBan: (item: QueueItem) => void
}

type RowActions = Pick<Props, 'onVote' | 'onPlayNow' | 'onUnpin' | 'onRemove' | 'onBan'>

/**
 * The host's queue. Interactive: drag-and-drop (dropping a song pins it to that slot on the
 * server, shown optimistically until the next queue_updated), votes, unpin/remove/ban. Otherwise a
 * read-only list for the clean stream.
 */
export function SortableQueue({ queue, interactive, onMove, ...actions }: Props) {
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

  const requests = items.filter((i) => !i.isAutoplay).length
  return (
    <section className="glass flex min-h-0 flex-1 flex-col rounded-3xl p-4" data-testid="sortable-queue" data-interactive={interactive}>
      <div className="mb-3 flex items-baseline justify-between gap-3 px-1">
        <h2 className="text-sm font-bold uppercase tracking-[0.3em] text-muted">{t.host.upNext}</h2>
        {items.length > 0 && (
          <span className="text-xs text-muted" data-testid="queue-counts">
            {t.queue.counts(requests, items.length - requests)}
          </span>
        )}
      </div>
      {items.length === 0 ? (
        <p className="m-auto max-w-64 py-6 text-center text-lg text-muted" data-testid="queue-empty">
          {t.host.emptyQueue}
        </p>
      ) : interactive ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
            <ol className="-mr-2 flex min-h-0 flex-col gap-2 overflow-y-auto pr-2" data-testid="up-next">
              {items.map((item, i) => (
                <SortableRow key={item.id} item={item} index={i} {...actions} />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      ) : (
        <ol className="-mr-2 flex min-h-0 flex-col gap-2 overflow-hidden pr-2" data-testid="up-next">
          {items.map((item, i) => (
            <QueueRow key={item.id} item={item} index={i} testid="queue-item" vote={<VoteButton item={item} />} actions={<VoteOffTag item={item} />} />
          ))}
        </ol>
      )}
    </section>
  )
}

function SortableRow({ item, index, onVote, onPlayNow, onUnpin, onRemove, onBan }: { item: QueueItem; index: number } & RowActions) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id })
  const iconBtn = 'flex h-9 w-9 items-center justify-center rounded-xl text-muted hover:bg-white/10 hover:text-ink'
  return (
    <QueueRow
      item={item}
      index={index}
      testid="queue-item"
      rowRef={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      dragging={isDragging}
      actions={<VoteOffTag item={item} />}
      leading={
        <button
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={t.host.controls.drag}
          title={t.host.controls.drag}
          className="flex h-12 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted hover:bg-white/10 hover:text-ink active:cursor-grabbing"
          data-testid="drag-handle"
        >
          <GripIcon className="h-4 w-4" />
        </button>
      }
      trailing={
        // Row actions appear on hover as an overlay (no layout space), so titles keep the room in the
        // narrow right column. The "Pinned by host" badge shows the pin state at all times.
        <span className="absolute right-[4.5rem] top-1/2 flex -translate-y-1/2 gap-1 rounded-xl bg-bg/85 p-1 opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <Tip attach text={t.playNow.tip}>
            <button onClick={() => onPlayNow(item)} aria-label={t.playNow.button} className={`${iconBtn} text-accent-2`} data-testid="row-play-now">
              <PlayIcon className="h-4 w-4" />
            </button>
          </Tip>
          {item.pinned && (
            <button
              onClick={() => onUnpin(item)}
              className="flex h-9 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-warn hover:bg-warn/15"
              title={t.host.controls.unpin}
              data-testid="unpin"
            >
              <PinIcon className="h-3.5 w-3.5" />
              {t.host.controls.unpin}
            </button>
          )}
          <button onClick={() => onRemove(item)} aria-label={t.host.controls.remove} title={t.host.controls.remove} className={iconBtn} data-testid="row-remove">
            <CloseIcon className="h-4 w-4" />
          </button>
          {item.addedBy && !item.byHost && (
            <button onClick={() => onBan(item)} aria-label={t.host.controls.ban} title={t.host.controls.ban} className={iconBtn} data-testid="row-ban">
              <BanIcon className="h-4 w-4" />
            </button>
          )}
        </span>
      }
      vote={<VoteButton item={item} onVote={() => onVote(item)} />}
    />
  )
}

/** The crowd's remove votes on a row ("Remove 2/4"), read-only: the host has an instant Remove. */
function VoteOffTag({ item }: { item: QueueItem }) {
  if (item.removeVotes === 0) return null
  return (
    <div className="mt-1">
      <VoteOffButton item={item} />
    </div>
  )
}
