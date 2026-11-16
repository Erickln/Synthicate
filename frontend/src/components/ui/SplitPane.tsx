import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '../../i18n/en'
import { clampSplit, loadSplit, saveSplit, splitFromPointer } from '../../lib/split'
import { Tip } from './Tip'

function useWide(minWidth: number): boolean {
  const query = `(min-width: ${minWidth}px)`
  const [wide, setWide] = useState(() => window.matchMedia?.(query).matches ?? true)
  useEffect(() => {
    const mq = window.matchMedia?.(query)
    if (!mq) return
    const on = () => setWide(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [query])
  return wide
}

/**
 * Two columns with a draggable wall between them (like resizing table cells). Drag, use the
 * arrow keys, or double-click to reset; the split is remembered per device. Below `minWidth`
 * the columns stack instead.
 */
export function SplitPane({
  left,
  right,
  storageKey,
  defaultPct,
  minWidth,
  className = '',
  stackedClassName = 'flex flex-col gap-4',
  alignStart = false,
  testid,
}: {
  left: ReactNode
  right: ReactNode
  storageKey: string
  defaultPct: number
  minWidth: number
  className?: string
  stackedClassName?: string
  alignStart?: boolean
  testid?: string
}) {
  const wide = useWide(minWidth)
  const [pct, setPct] = useState(() => loadSplit(storageKey, defaultPct))
  const ref = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const set = useCallback(
    (v: number) => {
      const next = clampSplit(v)
      setPct(next)
      saveSplit(storageKey, next)
    },
    [storageKey],
  )

  if (!wide) {
    return (
      <div className={`${stackedClassName} ${className}`} data-testid={testid} data-split="stacked">
        {left}
        {right}
      </div>
    )
  }

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging.current || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    setPct(splitFromPointer(e.clientX, r.left, r.width))
  }
  const endDrag = (e: React.PointerEvent) => {
    if (!dragging.current) return
    dragging.current = false
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    set(pct)
  }

  return (
    <div
      ref={ref}
      className={`grid ${alignStart ? 'items-start' : ''} ${className}`}
      style={{ gridTemplateColumns: `minmax(0, ${pct}fr) 1rem minmax(0, ${100 - pct}fr)` }}
      data-testid={testid}
      data-split={pct}
    >
      {left}
      <Tip attach text={t.split.handle}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-valuemin={30}
        aria-valuemax={75}
        aria-valuenow={Math.round(pct)}
        aria-label={t.split.handle}
        tabIndex={0}
        className={`group relative flex cursor-col-resize touch-none justify-center self-stretch outline-none ${alignStart ? 'min-h-[60vh]' : ''}`}
        onPointerDown={(e) => {
          dragging.current = true
          e.currentTarget.setPointerCapture?.(e.pointerId)
          e.preventDefault()
        }}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={() => set(defaultPct)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') set(pct - 2)
          else if (e.key === 'ArrowRight') set(pct + 2)
          else return
          e.preventDefault()
        }}
        data-testid="split-handle"
      >
        <span className="my-6 w-1 rounded-full bg-white/10 transition group-hover:bg-accent/70 group-focus-visible:bg-accent/70 group-active:bg-accent" />
      </div>
      </Tip>
      {right}
    </div>
  )
}
