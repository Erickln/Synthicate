import { t } from '../i18n/en'
import type { RosterUser } from '../types/ws'
import { UsersIcon } from './icons'
import { BarButton, Drawer } from './ui/overlay'

/** Header button that opens the people drawer; shows the live count. */
export function PeopleButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <BarButton onClick={onClick} testid="people-open" data-count={count} title={t.people.title}>
      <UsersIcon className="h-5 w-5" />
      <span className="hidden sm:inline">{t.people.open(count)}</span>
      <span className="sm:hidden">{count}</span>
    </BarButton>
  )
}

/** Active users, in a slide-out drawer. The host gets Make/Remove moderator buttons. */
export function PeopleDrawer({
  users,
  myPublicId,
  canManage,
  onSetModerator,
  onClose,
}: {
  users: RosterUser[]
  myPublicId: string | null
  canManage: boolean
  onSetModerator?: (user: RosterUser, moderator: boolean) => void
  onClose: () => void
}) {
  return (
    <Drawer
      title={
        <>
          <UsersIcon className="h-5 w-5 text-accent-2" />
          {t.host.people(users.length)}
        </>
      }
      onClose={onClose}
      testid="people-drawer"
    >
      <ul className="flex flex-col gap-1.5" data-testid="people-list" data-count={users.length}>
        {users.map((u) => (
          <li key={u.publicId} className="flex min-h-12 items-center gap-3 rounded-2xl bg-surface-2/60 px-3" data-testid="person" data-public-id={u.publicId} data-role={u.role}>
            <Avatar name={u.nickname || t.guest.aGuest} role={u.role} />
            <span className="min-w-0 flex-1 truncate font-medium">
              {u.nickname || t.guest.aGuest}
              {u.publicId === myPublicId && <span className="ml-1 text-xs text-muted">({t.host.you})</span>}
            </span>
            {u.role === 'host' && <RoleBadge tone="accent">{t.host.roleHost}</RoleBadge>}
            {u.role === 'moderator' && <RoleBadge tone="warn">{t.host.roleMod}</RoleBadge>}
            {canManage && u.role !== 'host' && onSetModerator && (
              <button
                onClick={() => onSetModerator(u, u.role !== 'moderator')}
                className="shrink-0 rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold hover:bg-white/15"
                data-testid="set-mod"
              >
                {u.role === 'moderator' ? t.host.removeMod : t.host.makeMod}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Drawer>
  )
}

function Avatar({ name, role }: { name: string; role: RosterUser['role'] }) {
  const tone = role === 'host' ? 'bg-accent-grad text-white' : role === 'moderator' ? 'bg-warn/25 text-warn' : 'bg-white/10 text-ink'
  return <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold uppercase ${tone}`}>{name.trim().charAt(0) || '?'}</span>
}

function RoleBadge({ tone, children }: { tone: 'accent' | 'warn'; children: React.ReactNode }) {
  const cls = tone === 'accent' ? 'bg-accent/20 text-accent-2' : 'bg-warn/20 text-warn'
  return <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${cls}`}>{children}</span>
}
