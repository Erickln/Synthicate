import { useEffect, useRef, useState } from 'react'
import { useChaosPrefs } from '../effects/chaos/prefs'
import { registerClick } from '../effects/unlock'
import { t } from '../i18n/en'
import { ApiError, getLyrics, type Lyrics } from '../lib/api'
import { currentLineIndex, timelinePosition } from '../lib/lyrics'
import { LruCache } from '../lib/lru'
import { readKey, writeKey } from '../lib/storage'
import { useRoomStore } from '../stores/roomStore'
import type { Song } from '../types/ws'
import { Tip } from './ui/Tip'

type Mode = 'full' | 'line'
type State = { status: 'idle' | 'loading' | 'none' | 'error' } | { status: 'ready'; data: Lyrics }

const CHAOS_TOGGLES = 10
const CHAOS_WINDOW_MS = 8000
const SIZE_MIN = 15
const SIZE_MAX = 80
const SIZE_DEFAULT = 40
const clampSize = (v: number) => Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, v)))
// Bounded: a long party plays hundreds of songs (the page used to keep every song's lyrics).
const cache = new LruCache<string, Lyrics | null>(30)

/** Lyrics of the song now playing (cached per song). */
function useLyrics(song: Song | null, enabled: boolean): State {
  const [state, setState] = useState<{ id: string; s: State }>({ id: '', s: { status: 'idle' } })
  const id = song?.videoId ?? ''
  useEffect(() => {
    if (!enabled || !song || cache.has(song.videoId)) return
    const ctl = new AbortController()
    getLyrics(song, ctl.signal)
      .then((data) => {
        cache.set(song.videoId, data)
        setState({ id: song.videoId, s: { status: 'ready', data } })
      })
      .catch((err) => {
        if (ctl.signal.aborted) return
        const none = err instanceof ApiError && err.code === 'no_lyrics'
        if (none) cache.set(song.videoId, null)
        setState({ id: song.videoId, s: { status: none ? 'none' : 'error' } })
      })
    return () => ctl.abort()
  }, [enabled, song])
  if (!song) return { status: 'idle' }
  if (cache.has(id)) {
    const hit = cache.get(id)
    return hit ? { status: 'ready', data: hit } : { status: 'none' }
  }
  return state.id === id ? state.s : { status: 'loading' }
}

/** The party's playback position, ticking while the panel shows timed lyrics. */
function usePosition(active: boolean): number {
  const { positionMs, receivedAt, paused } = useRoomStore()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active || paused) return
    const id = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(id)
  }, [active, paused])
  return timelinePosition({ positionMs, receivedAt, paused }, now)
}

/**
 * Lyrics button + resizable panel at the top of the right column (host and guests). Two modes,
 * like YouTube Music: all lyrics (current line highlighted and kept in view) or just the current
 * line. Timing comes from the party's shared timeline, so it matches the music on every screen.
 * Open/closed, mode and size are remembered per device.
 */
export function LyricsDock({ showToggle = true }: { showToggle?: boolean }) {
  const [open, setOpen] = useState(() => readKey('syn.lyrics.open') === '1')
  const [mode, setMode] = useState<Mode>(() => (readKey('syn.lyrics.mode') === 'line' ? 'line' : 'full'))
  const [size, setSize] = useState(() => {
    const v = Number(readKey('syn.lyrics.size'))
    return Number.isFinite(v) && v > 0 ? clampSize(v) : SIZE_DEFAULT
  })
  const nowPlaying = useRoomStore((s) => s.nowPlaying)
  const song = nowPlaying?.song ?? null
  const lyrics = useLyrics(song, open)
  const synced = lyrics.status === 'ready' && lyrics.data.synced
  const position = usePosition(open && synced)
  const panelRef = useRef<HTMLElement>(null)
  const dragging = useRef(false)

  // Secret: toggling the lyrics 10 times in a row (within 8 s) switches Chaos Mode on or off.
  const toggles = useRef<number[]>([])
  const toggle = () => {
    const res = registerClick(toggles.current, Date.now(), CHAOS_TOGGLES, CHAOS_WINDOW_MS)
    toggles.current = res.times
    if (res.triggered) {
      const { enabled, update } = useChaosPrefs.getState()
      update({ unlocked: true, enabled: !enabled })
      useRoomStore.getState().pushToast(enabled ? t.chaos.off : t.chaos.on, 'info')
    }
    setOpen((o) => {
      writeKey('syn.lyrics.open', o ? '0' : '1')
      return !o
    })
  }
  const pickMode = (m: Mode) => {
    setMode(m)
    writeKey('syn.lyrics.mode', m)
  }
  const saveSize = (v: number) => {
    const next = clampSize(v)
    setSize(next)
    writeKey('syn.lyrics.size', String(next))
  }
  const sizeFromPointer = (clientY: number) => {
    const panel = panelRef.current
    const column = panel?.parentElement
    if (!panel || !column) return size
    const col = column.getBoundingClientRect()
    return clampSize(((clientY - panel.getBoundingClientRect().top) / Math.max(col.height, 1)) * 100)
  }

  const effectiveMode: Mode = synced ? mode : 'full'
  return (
    <>
      {showToggle && (
        <div className="flex shrink-0 items-center gap-2">
          <Tip attach text={open ? t.lyrics.hide : t.lyrics.show}>
            <button
              onClick={toggle}
              aria-pressed={open}
              className={`inline-flex min-h-10 items-center gap-2 rounded-2xl px-4 text-sm font-semibold transition ${open ? 'bg-accent-grad text-white shadow-lg shadow-accent/25' : 'glass text-ink hover:bg-white/10'}`}
              data-testid="lyrics-toggle"
            >
              <span aria-hidden className="text-base leading-none">♪</span>
              {t.lyrics.button}
            </button>
          </Tip>
        </div>
      )}
      {open && (
        <section
          ref={panelRef}
          className="glass relative flex max-h-[60vh] min-h-32 shrink-0 flex-col rounded-3xl p-3 pb-4 lg:max-h-none"
          style={{ flexBasis: `${size}%` }}
          data-testid="lyrics-panel"
          data-status={lyrics.status}
          data-synced={synced}
          data-mode={effectiveMode}
          data-source={lyrics.status === 'ready' ? lyrics.data.source : undefined}
        >
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <h2 className="text-xs font-bold uppercase tracking-[0.25em] text-muted">{t.lyrics.title}</h2>
            <div className="flex rounded-xl bg-surface-2 p-0.5 text-xs font-semibold">
              <ModeButton active={effectiveMode === 'full'} onClick={() => pickMode('full')} testid="lyrics-mode-full">
                {t.lyrics.full}
              </ModeButton>
              <Tip attach text={synced ? t.lyrics.line : t.lyrics.lineNeedsTimed}>
                <button
                  onClick={() => synced && pickMode('line')}
                  aria-disabled={!synced}
                  aria-pressed={effectiveMode === 'line'}
                  className={`rounded-lg px-2.5 py-1 ${effectiveMode === 'line' ? 'bg-white/15 text-ink' : 'text-muted'} ${synced ? 'hover:text-ink' : 'cursor-not-allowed opacity-50'}`}
                  data-testid="lyrics-mode-line"
                >
                  {t.lyrics.line}
                </button>
              </Tip>
            </div>
          </div>
          <LyricsBody state={lyrics} mode={effectiveMode} position={position} hasSong={!!song} />
          {lyrics.status === 'ready' && <p className="mt-1 px-1 text-[11px] text-muted">{t.lyrics.source(lyrics.data.source)}</p>}
          <Tip attach text={t.lyrics.resize}>
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label={t.lyrics.resize}
              aria-valuemin={SIZE_MIN}
              aria-valuemax={SIZE_MAX}
              aria-valuenow={size}
              tabIndex={0}
              className="group absolute inset-x-6 -bottom-2 flex h-4 cursor-row-resize touch-none items-center justify-center outline-none"
              onPointerDown={(e) => {
                dragging.current = true
                e.currentTarget.setPointerCapture?.(e.pointerId)
                e.preventDefault()
              }}
              onPointerMove={(e) => dragging.current && setSize(sizeFromPointer(e.clientY))}
              onPointerUp={(e) => {
                if (!dragging.current) return
                dragging.current = false
                saveSize(sizeFromPointer(e.clientY))
              }}
              onDoubleClick={() => saveSize(SIZE_DEFAULT)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') saveSize(size - 3)
                else if (e.key === 'ArrowDown') saveSize(size + 3)
                else return
                e.preventDefault()
              }}
              data-testid="lyrics-resize"
            >
              <span className="h-1 w-16 rounded-full bg-white/15 transition group-hover:bg-accent/70 group-focus-visible:bg-accent/70" />
            </div>
          </Tip>
        </section>
      )}
    </>
  )
}

function ModeButton({ active, onClick, testid, children }: { active: boolean; onClick: () => void; testid: string; children: React.ReactNode }) {
  return (
    <button onClick={onClick} aria-pressed={active} className={`rounded-lg px-2.5 py-1 ${active ? 'bg-white/15 text-ink' : 'text-muted hover:text-ink'}`} data-testid={testid}>
      {children}
    </button>
  )
}

function LyricsBody({ state, mode, position, hasSong }: { state: State; mode: Mode; position: number; hasSong: boolean }) {
  const listRef = useRef<HTMLDivElement>(null)
  const lines = state.status === 'ready' && state.data.synced ? state.data.lines : []
  const idx = currentLineIndex(lines, position)

  // Keep the current line centered in "all lyrics" mode (scroll the panel, never the page).
  useEffect(() => {
    const box = listRef.current
    const el = box?.querySelector<HTMLElement>(`[data-line="${idx}"]`)
    if (!box || !el) return
    box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' })
  }, [idx, mode])

  const message = (text: string) => <p className="m-auto px-4 py-6 text-center text-sm text-muted">{text}</p>
  if (!hasSong) return message(t.lyrics.nothing)
  if (state.status !== 'ready') {
    return message(state.status === 'none' ? t.lyrics.none : state.status === 'error' ? t.lyrics.failed : t.lyrics.loading)
  }
  const { data } = state
  if (!data.synced) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-1">
        <p className="mb-2 text-[11px] text-muted">{t.lyrics.notTimed}</p>
        <p className="whitespace-pre-line text-base leading-relaxed text-ink/90" data-testid="lyrics-text">
          {data.text}
        </p>
      </div>
    )
  }
  const text = (i: number) => (i >= 0 && i < lines.length ? lines[i].text.trim() || '♪' : '')
  if (mode === 'line') {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden px-3 text-center" data-testid="lyrics-line-view">
        <p className="line-clamp-2 text-sm text-muted/70">{text(idx - 1)}</p>
        <p key={idx} className="animate-[fade-in_0.3s_ease-out_both] bg-accent-grad bg-clip-text text-2xl font-black leading-snug text-transparent xl:text-3xl" data-testid="lyrics-current">
          {idx >= 0 ? text(idx) : '♪'}
        </p>
        <p className="line-clamp-2 text-sm text-muted">{text(idx + 1)}</p>
      </div>
    )
  }
  return (
    <div ref={listRef} className="relative min-h-0 flex-1 overflow-y-auto px-1 py-2 [mask-image:linear-gradient(transparent,#000_12%,#000_88%,transparent)]">
      {lines.map((line, i) => (
        <p
          key={i}
          data-line={i}
          data-current={i === idx}
          className={`py-1 text-lg font-bold leading-snug transition-all duration-300 ${i === idx ? 'scale-[1.02] text-ink' : i < idx ? 'text-muted/50' : 'text-muted/80'}`}
          data-testid="lyrics-line"
        >
          {line.text.trim() || '♪'}
        </p>
      ))}
    </div>
  )
}
