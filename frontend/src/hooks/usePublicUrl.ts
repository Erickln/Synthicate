import { useEffect, useState } from 'react'
import { getConfig } from '../lib/api'
import { resolvePublicBase } from '../lib/format'

const BUILD_TIME_URL = import.meta.env.VITE_PUBLIC_URL as string | undefined

/** The base URL friends should use (the party's tunnel URL when the backend knows it). */
export function usePublicUrl(): string {
  const [runtime, setRuntime] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    getConfig()
      .then((c) => alive && setRuntime(c.publicUrl))
      .catch(() => {}) // older backend or offline: fall back to build-time/origin
    return () => {
      alive = false
    }
  }, [])
  return resolvePublicBase(runtime, BUILD_TIME_URL, window.location.origin)
}
