import { useState } from 'react'
import { t } from '../i18n/en'
import { getPeopleCollapsed, setPeopleCollapsed } from '../lib/prefs'
import type { RosterUser } from '../types/ws'
import { UsersIcon } from './icons'
import { Tip } from './ui/Tip'

/**
 * Active users, at the bottom of the right column under the queue. Hide/Show collapses it to its
 * header so the queue above grows into the freed space (remembered per device). The host gets
 * Make/Remove moderator buttons.
 */
export function PeoplePanel({
  users,
  myPublicId,
  canManage,
  onSetModerator,
}: {
  users: RosterUser[]
  myPublicId: string | null
  canManage: boolean
  onSetModerator?: (user: RosterUser, moderator: boolean) => void
}) {
  const [collapsed, setCollapsed] = useState(getPeopleCollapsed)
  const toggle = () =>
    setCollapsed((c) => {
      setPeopleCollapsed(!c)
      return !c
    })
  return (
    <section className="glass flex max-h-[40%] min-h-0 shrink-0 flex-col rounded-3xl p-3" data-testid="people-panel" data-collapsed={collapsed}>
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.25em] text-muted">
          <UsersIcon className="h-4 w-4 text-accent-2" />
          {t.people.title(users.length)}
        </h2>
        <button
          onClick={toggle}
          aria-expanded={!collapsed}
          className="rounded-xl px-3 py-1.5 text-xs font-semibold text-muted hover:bg-white/10 hover:text-ink"
          data-testid="people-toggle"
        >
          {collapsed ? t.people.show : t.people.hide}
        </button>
      </div>
      {!collapsed && (
        <ul className="mt-2 flex min-h-0 flex-col gap-1.5 overflow-y-auto" data-testid="people-list" data-count={users.length}>
          {users.map((u) => (
            <li key={u.publicId} className="flex min-h-11 shrink-0 items-center gap-3 rounded-2xl bg-surface-2/60 px-3" data-testid="person" data-public-id={u.publicId} data-role={u.role}>
              <Avatar name={u.nickname || t.guest.aGuest} role={u.role} />
              <span className="min-w-0 flex-1 truncate font-medium">
                {u.nickname || t.guest.aGuest}
                {u.publicId === myPublicId && <span className="ml-1 text-xs text-muted">({t.host.you})</span>}
              </span>
              {u.role === 'host' && <RoleBadge tone="accent" tip={t.tips.host}>{t.host.roleHost}</RoleBadge>}
              {u.role === 'cohost' && <RoleBadge tone="accent" tip={t.tips.cohost}>{t.host.roleCohost}</RoleBadge>}
              {u.role === 'moderator' && <RoleBadge tone="warn" tip={t.tips.mod}>{t.host.roleMod}</RoleBadge>}
              {canManage && u.role !== 'host' && u.role !== 'cohost' && u.publicId !== myPublicId && onSetModerator && (
                <button
                  onClick={() => onSetModerator(u, u.role !== 'moderator')}
                  className="shrink-0 rounded-xl bg-white/10 px-3 py-1.5 text-xs font-semibold hover:bg-white/15"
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

function Avatar({ name, role }: { name: string; role: RosterUser['role'] }) {
  const tone = role === 'host' || role === 'cohost' ? 'bg-accent-grad text-white' : role === 'moderator' ? 'bg-warn/25 text-warn' : 'bg-white/10 text-ink'
  return <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold uppercase ${tone}`}>{name.trim().charAt(0) || '?'}</span>
}

function RoleBadge({ tone, tip, children }: { tone: 'accent' | 'warn'; tip: string; children: React.ReactNode }) {
  const cls = tone === 'accent' ? 'bg-accent/20 text-accent-2' : 'bg-warn/20 text-warn'
  return (
    <Tip text={tip}>
      <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${cls}`}>{children}</span>
    </Tip>
  )
}
