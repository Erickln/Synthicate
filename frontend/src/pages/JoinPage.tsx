import { Link, useParams } from 'react-router'
import { t } from '../i18n/en'

// Placeholder until Phase 5 (Guest view), so QR links already resolve.
export default function JoinPage() {
  const code = (useParams().code ?? '').toUpperCase()
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <h1 className="font-mono text-5xl font-black tracking-[0.2em]">{t.join.roomCode(code)}</h1>
      <p className="text-muted">{t.join.comingSoon}</p>
      <Link to="/" className="rounded-xl bg-surface-2 px-5 py-3 font-medium hover:bg-line">
        {t.end.home}
      </Link>
    </main>
  )
}
