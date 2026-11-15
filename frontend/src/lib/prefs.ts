// Per-device preferences (never sent to the server). localStorage access is guarded: it can be
// unavailable in private mode, so values fall back to defaults.

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* storage unavailable */
  }
}

/** "Listen on this device" is ON unless the guest opted out. */
export const getListenPref = (): boolean => read('dj.listen') !== '0'
export const setListenPref = (on: boolean): void => write('dj.listen', on ? '1' : '0')

export interface VolumeState {
  level: number // 0-100
  muted: boolean
}

export function parseVolume(raw: string | null): VolumeState {
  try {
    const v = JSON.parse(raw ?? '') as Partial<VolumeState>
    const level = typeof v.level === 'number' && Number.isFinite(v.level) ? Math.round(Math.min(100, Math.max(0, v.level))) : 100
    return { level, muted: v.muted === true }
  } catch {
    return { level: 100, muted: false }
  }
}

/**
 * True when this device should be silent: muted, or the slider at 0. YouTube's player ignores a
 * plain setVolume(0) once unMute() runs (it restores its last audible level), so level 0 must be
 * applied as an explicit mute.
 */
export const isSilent = (v: VolumeState): boolean => v.muted || v.level <= 0

/** Is this people panel collapsed? (per device; shown by default) */
export const getPeopleCollapsed = (): boolean => read('dj.peopleCollapsed') === '1'
export const setPeopleCollapsed = (on: boolean): void => write('dj.peopleCollapsed', on ? '1' : '0')

export const getVolume = (): VolumeState => parseVolume(read('dj.volume'))
export const setVolumePref = (v: VolumeState): void => write('dj.volume', JSON.stringify(v))

/** The QR code is hidden until the host shows it. */
export const getShowQr = (): boolean => read('dj.showQr') === '1'
export const setShowQr = (on: boolean): void => write('dj.showQr', on ? '1' : '0')
