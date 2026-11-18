import { useCallback, useState } from 'react'
import { clampCrossfade, parseCrossfade } from '../lib/crossfade'
import { readKey, writeKey } from '../lib/storage'

/** This device's crossfade (seconds, 0 = Off, the default). Local only, like the volume. */
export function useCrossfade(): [number, (s: number) => void] {
  const [seconds, setSeconds] = useState(() => parseCrossfade(readKey('syn.crossfade')))
  const update = useCallback((s: number) => {
    const v = clampCrossfade(s)
    setSeconds(v)
    writeKey('syn.crossfade', String(v))
  }, [])
  return [seconds, update]
}
