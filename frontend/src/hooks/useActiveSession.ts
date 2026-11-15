import { useEffect, useState } from 'react'
import { getSession } from '../lib/api'

export const SESSION_POLL_MS = 3000

/**
 * Single-room mode: finds the running party (polling until one starts). `skip` is a room code to
 * ignore, e.g. the party that just ended or banned us, so we wait for the next one.
 */
export function useActiveSession(skip: string | null): string | null {
  const [found, setFound] = useState<string | null>(null)
  const current = found && found !== skip ? found : null

  useEffect(() => {
    if (current) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      try {
        const s = await getSession()
        if (alive && s.code && s.code !== skip) {
          setFound(s.code)
          return
        }
      } catch {
        /* no party yet, or offline: keep waiting */
      }
      if (alive) timer = setTimeout(tick, SESSION_POLL_MS)
    }
    void tick()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [current, skip])

  return current
}
