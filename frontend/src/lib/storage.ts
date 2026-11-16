// Guarded localStorage access with an in-memory fallback (private mode, blocked site data).
// Keys are `syn.*`; values saved under the project's old `dj.*` names are migrated on first read,
// so guests keep their identity, nickname and preferences across the rename.

const memory = new Map<string, string>()

/** The pre-rename key for a `syn.*` key (or null). */
export const legacyKey = (key: string): string | null => (key.startsWith('syn.') ? `dj.${key.slice(4)}` : null)

function rawGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function readKey(key: string): string | null {
  const v = rawGet(key)
  if (v !== null) return v
  const old = legacyKey(key)
  const migrated = old ? rawGet(old) : null
  if (migrated !== null) {
    writeKey(key, migrated)
    return migrated
  }
  return memory.get(key) ?? null
}

export function writeKey(key: string, value: string): void {
  memory.set(key, value)
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* storage unavailable */
  }
}

export function removeKey(key: string): void {
  memory.delete(key)
  for (const k of [key, legacyKey(key)]) {
    if (!k) continue
    try {
      window.localStorage.removeItem(k)
    } catch {
      /* storage unavailable */
    }
  }
}
