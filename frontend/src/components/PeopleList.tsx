import { useState } from 'react'
import { t } from '../i18n/en'
import type { RosterUser } from '../types/ws'

/**
 * Who's connected right now, visible to everyone. The host gets Make/Remove moderator buttons.
 */
export function PeopleList({
  users,
  myPublicId,
  canManage,
  onSetModerator,
  collapsible = false,
  defaultOpen = true,
}: {
  users: RosterUser[]
  myPublicId: string | null
  canManage: boolean
  onSetModerator?: (user: RosterUser, moderator: boolean) => void
  collapsible?: boolean
  /** Shown expanded unless the viewer collapses it: everyone (guests, moderators, host) sees who's here. */
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(!collapsible || defaultOpen)
  return (
    <section className="rounded-2xl bg-surface p-4" data-testid="people-list" data-count={users.length}>
      <button
        onClick={() => collapsible && setOpen((o) => !o)}
        className={`flex w-full items-center justify-between text-left text-xs font-semibold uppercase tracking-[0.25em] text-muted ${collapsible ? 'cursor-pointer' : 'cursor-default'}`}
        aria-expanded={open}
        data-testid="people-toggle"
      >
        {t.host.people(users.length)}
        {collapsible && <span aria-hidden>{open ? '−' : '+'}</span>}
      </button>
      {open && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {users.map((u) => (
            <li key={u.publicId} className="flex min-h-10 items-center gap-2 rounded-lg px-2" data-testid="person" data-public-id={u.publicId} data-role={u.role}>
              <span className="min-w-0 flex-1 truncate">
                {u.nickname || t.guest.aGuest}
                {u.publicId === myPublicId && <span className="ml-1 text-xs text-muted">({t.host.you})</span>}
              </span>
              {u.role === 'host' && <RoleBadge tone="accent">{t.host.roleHost}</RoleBadge>}
              {u.role === 'moderator' && <RoleBadge tone="warn">{t.host.roleMod}</RoleBadge>}
              {canManage && u.role !== 'host' && onSetModerator && (
                <button
                  onClick={() => onSetModerator(u, u.role !== 'moderator')}
                  className="shrink-0 rounded-lg bg-surface-2 px-2.5 py-1.5 text-xs font-semibold hover:bg-line"
                  data-testid="set-mod"
                >
                  {u.role === 'moderator' ? t.host.removeMod : t.host.makeMod}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function RoleBadge({ tone, children }: { tone: 'accent' | 'warn'; children: React.ReactNode }) {
  const cls = tone === 'accent' ? 'bg-accent/20 text-accent-2' : 'bg-warn/20 text-warn'
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${cls}`}>{children}</span>
}
