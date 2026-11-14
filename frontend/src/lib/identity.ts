// Anonymous identity and host tokens, persisted in localStorage.
// Storage can be unavailable (private mode, blocked site data), so every access is guarded and
// falls back to memory for the lifetime of the page.

const GUEST_KEY = 'dj.guestId'
const NICK_KEY = 'dj.nickname'
const LAST_HOSTED_KEY = 'dj.lastHostedRoom'
const hostKey = (code: string) => `dj.hostToken.${code.toUpperCase()}`

const memory = new Map<string, string>()

function read(key: string): string | null {
  try {
    const v = window.localStorage.getItem(key)
    if (v !== null) return v
  } catch {
    /* storage unavailable */
  }
  return memory.get(key) ?? null
}

function write(key: string, value: string): void {
  memory.set(key, value)
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* storage unavailable */
  }
}

function remove(key: string): void {
  memory.delete(key)
  try {
    window.localStorage.removeItem(key)
  } catch {
    /* storage unavailable */
  }
}

/** UUID v4. crypto.randomUUID only exists in secure contexts (https/localhost), but phones on the
 *  LAN use plain http, so fall back to getRandomValues, which works everywhere. */
export function newUUID(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export function getGuestId(): string {
  let id = read(GUEST_KEY)
  if (!id) {
    id = newUUID()
    write(GUEST_KEY, id)
  }
  return id
}

export const getNickname = (): string => read(NICK_KEY) ?? ''
/** True once the guest picked a nickname or explicitly skipped (stored as ''). */
export const hasChosenNickname = (): boolean => read(NICK_KEY) !== null
export const setNickname = (nick: string): void => write(NICK_KEY, nick.trim().slice(0, 24))

export const getHostToken = (code: string): string | null => read(hostKey(code))

export function setHostToken(code: string, token: string): void {
  write(hostKey(code), token)
  write(LAST_HOSTED_KEY, code.toUpperCase())
}

export function clearHostToken(code: string): void {
  remove(hostKey(code))
  if (read(LAST_HOSTED_KEY) === code.toUpperCase()) remove(LAST_HOSTED_KEY)
}

/** The last room this browser hosted, if its token is still stored. */
export function lastHostedRoom(): string | null {
  const code = read(LAST_HOSTED_KEY)
  return code && getHostToken(code) ? code : null
}
