import { useId, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * Hover/focus tooltip with detailed text. Rendered in a fixed layer on <body>, so scrolling
 * containers (the queue) never clip it. Accessible: the trigger is described by the tooltip.
 */
export function Tip({ text, children, testid }: { text: ReactNode; children: ReactNode; testid?: string }) {
  const id = useId()
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null)
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const below = r.top < 90 // not enough room above: show under the tag
    setPos({ x: Math.min(Math.max(r.left + r.width / 2, 140), window.innerWidth - 140), y: below ? r.bottom + 8 : r.top - 8, below })
  }
  const hide = () => setPos(null)
  return (
    <>
      <span
        className="inline-flex cursor-help"
        aria-describedby={pos ? id : undefined}
        tabIndex={0}
        onMouseEnter={(e) => show(e.currentTarget)}
        onMouseLeave={hide}
        onFocus={(e) => show(e.currentTarget)}
        onBlur={hide}
        data-testid={testid}
      >
        {children}
      </span>
      {pos &&
        createPortal(
          <span
            id={id}
            role="tooltip"
            className="glass-strong pointer-events-none fixed z-[60] w-max max-w-72 animate-[fade-in_0.12s_ease-out_both] rounded-xl px-3 py-2 text-left text-xs font-medium normal-case leading-snug tracking-normal text-ink shadow-2xl"
            style={{ left: pos.x, top: pos.y, transform: `translate(-50%, ${pos.below ? '0' : '-100%'})` }}
            data-testid="tooltip"
          >
            {text}
          </span>,
          document.body,
        )}
    </>
  )
}
