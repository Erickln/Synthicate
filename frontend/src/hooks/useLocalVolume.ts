import { useCallback, useState } from 'react'
import { getVolume, setVolumePref, type VolumeState } from '../lib/prefs'

/** This device's volume. Strictly local: saved in localStorage, never sent over the WebSocket. */
export function useLocalVolume(): [VolumeState, (v: VolumeState) => void] {
  const [volume, setVolume] = useState<VolumeState>(getVolume)
  const update = useCallback((v: VolumeState) => {
    setVolume(v)
    setVolumePref(v)
  }, [])
  return [volume, update]
}
