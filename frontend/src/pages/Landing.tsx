import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { t } from '../i18n/en'
import { ApiError, createRoom, getConfig, isValidRoomCode } from '../lib/api'
import { lastHostedRoom, setHostToken } from '../lib/identity'
import { errorText } from '../stores/roomStore'

export default function Landing() {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [resumeCode] = useState(lastHostedRoom)
  // Visitors who arrive through the party tunnel can only join; the host PC starts parties.
  const [canCreate, setCanCreate] = useState(true)
  useEffect(() => {
    let alive = true
    getConfig()
      .then((c) => alive && setCanCreate(c.canCreateRoom !== false))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  async function start() {
    setCreating(true)
    setError(null)
    try {
      const room = await createRoom()
      setHostToken(room.code, room.hostToken)
      navigate(`/host/${room.code}`)
    } catch (err) {
      setError(err instanceof ApiError ? errorText(err.code) : t.errors.network)
      setCreating(false)
    }
  }

  function join(e: FormEvent) {
    e.preventDefault()
    const c = code.trim().toUpperCase()
    if (!isValidRoomCode(c)) {
      setError(t.landing.invalidCode)
      return
    }
    navigate(`/join/${c}`)
  }

  return (
    <main className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-10 px-4 py-12">
      <header className="text-center">
        <h1 className="text-5xl font-black tracking-tight">
          Democra<span className="text-accent">Jam</span>
        </h1>
        <p className="mt-3 text-muted">{t.tagline}</p>
      </header>

      {canCreate && (
      <section className="flex flex-col gap-3 rounded-2xl bg-surface p-6">
        <button
          onClick={start}
          disabled={creating}
          data-testid="create-room"
          className="rounded-xl bg-accent py-4 text-xl font-bold text-white hover:bg-accent-2 disabled:opacity-50"
        >
          {creating ? t.landing.starting : t.landing.startParty}
        </button>
        <p className="text-center text-sm text-muted">{t.landing.startHint}</p>
        {resumeCode && (
          <Link to={`/host/${resumeCode}`} className="text-center text-sm font-medium text-accent-2 hover:underline">
            {t.landing.resumeHosting(resumeCode)}
          </Link>
        )}
      </section>
      )}

      <form onSubmit={join} className="flex flex-col gap-3 rounded-2xl bg-surface p-6">
        <h2 className="font-semibold">{t.landing.joinTitle}</h2>
        {!canCreate && <p className="text-sm text-muted">{t.landing.guestHint}</p>}
        <div className="flex gap-2">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 4))}
            placeholder={t.landing.joinPlaceholder}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 rounded-xl bg-surface-2 px-4 py-3 font-mono text-xl uppercase tracking-[0.3em] outline-none focus:ring-2 focus:ring-accent"
          />
          <button type="submit" className="rounded-xl bg-surface-2 px-5 font-semibold hover:bg-line">
            {t.landing.joinButton}
          </button>
        </div>
      </form>

      {error && <p className="text-center text-accent-2" role="alert">{error}</p>}
    </main>
  )
}
