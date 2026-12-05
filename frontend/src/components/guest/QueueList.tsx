import { t } from '../../i18n/en'
import type { QueueItem } from '../../types/ws'
import { QueueRow, RemoveMineButton, VoteButton, VoteOffButton } from '../ui/queue'

export interface ModActions {
  moveTop: (item: QueueItem) => void
  unpin: (item: QueueItem) => void
  remove: (item: QueueItem) => void
  ban: (item: QueueItem) => void
  /** Co-host only (host powers). */
  playNow?: (item: QueueItem) => void
  /** Public IDs moderators can't ban (the host and other moderators). */
  protectedIds: Set<string>
}

/** The guest's queue: big vote buttons; moderators also get row actions. */
export function QueueList({
  queue,
  synced,
  isPending,
  onToggleVote,
  onRemoveMine,
  onToggleVoteOff,
  mod,
}: {
  queue: QueueItem[]
  synced: boolean
  isPending: (key: string) => boolean
  onToggleVote: (item: QueueItem) => void
  onRemoveMine: (item: QueueItem) => void
  onToggleVoteOff: (item: QueueItem) => void
  mod?: ModActions
}) {
  const autoplay = queue.filter((i) => i.isAutoplay).length
  return (
    <section className="glass flex flex-col gap-3 rounded-3xl p-3 lg:min-h-0 lg:flex-1" data-testid="guest-queue">
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 className="text-xs font-bold uppercase tracking-[0.3em] text-muted">{t.guest.upNext}</h2>
        {queue.length > 0 && <span className="text-xs text-muted">{t.queue.counts(queue.length - autoplay, autoplay)}</span>}
      </div>
      {synced && queue.length === 0 && <p className="px-4 py-10 text-center text-muted">{t.guest.emptyQueue}</p>}
      <ol className="flex flex-col gap-2 lg:-mr-1.5 lg:min-h-0 lg:overflow-y-auto lg:pr-1.5">
        {queue.map((item, i) => (
          <QueueRow
            key={item.id}
            item={item}
            index={i}
            testid="guest-queue-item"
            vote={<VoteButton item={item} onVote={() => onToggleVote(item)} pending={isPending(item.id)} />}
            actions={
              mod ? (
                <>
                  <VoteOffButton item={item} />
                <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="mod-row-actions">
                  {mod.playNow && (
                    <RowButton onClick={() => mod.playNow?.(item)} testid="mod-play-now">
                      {t.playNow.button}
                    </RowButton>
                  )}
                  <RowButton onClick={() => (item.pinned ? mod.unpin(item) : mod.moveTop(item))} testid={item.pinned ? 'mod-unpin' : 'mod-move-top'}>
                    {item.pinned ? t.host.controls.unpin : t.guest.moveTop}
                  </RowButton>
                  <RowButton onClick={() => mod.remove(item)} testid="mod-remove">
                    {t.host.controls.remove}
                  </RowButton>
                  {item.addedBy && !mod.protectedIds.has(item.addedBy.publicId) && (
                    <RowButton onClick={() => mod.ban(item)} testid="mod-ban">
                      {t.host.controls.ban}
                    </RowButton>
                  )}
                </div>
                </>
              ) : (
                (item.canRemove || item.canVoteOff) && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="guest-row-actions">
                    {item.canRemove ? (
                      <RemoveMineButton onRemove={() => onRemoveMine(item)} pending={isPending('rm:' + item.id)} />
                    ) : (
                      <VoteOffButton item={item} onToggle={() => onToggleVoteOff(item)} pending={isPending('off:' + item.id)} />
                    )}
                  </div>
                )
              )
            }
          />
        ))}
      </ol>
      {autoplay > 0 && <p className="px-1 text-xs text-muted">{t.queue.autoplayNote}</p>}
    </section>
  )
}

function RowButton({ onClick, testid, children }: { onClick: () => void; testid: string; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className="rounded-xl bg-white/10 px-3 py-1.5 text-xs font-semibold text-muted hover:bg-white/15 hover:text-ink" data-testid={testid}>
      {children}
    </button>
  )
}
