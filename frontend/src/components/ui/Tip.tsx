import { cloneElement, isValidElement, useId, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type Handlers = {
  onMouseEnter?: (e: React.MouseEvent<HTMLElement>) => void
  onMouseLeave?: (e: React.MouseEvent<HTMLElement>) => void
  onFocus?: (e: React.FocusEvent<HTMLElement>) => void
  onBlur?: (e: React.FocusEvent<HTMLElement>) => void
  'aria-describedby'?: string
}

/**
 * Hover/focus tooltip with detailed text. Rendered in a fixed layer on <body>, so scrolling
 * containers (the queue) never clip it. Accessible: the trigger is described by the tooltip.
 * `attach` puts the tooltip on the child element itself (no wrapper), e.g. for grid cells.
 */
export function Tip({ text, children, testid, attach = false }: { text: ReactNode; children: ReactNode; testid?: string; attach?: boolean }) {
  const id = useId()
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null)
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const below = r.top < 90 // not enough room above: show under the element
    setPos({ x: Math.min(Math.max(r.left + r.width / 2, 140), window.innerWidth - 140), y: below ? r.bottom + 8 : r.top - 8, below })
  }
  const hide = () => setPos(null)
  const tooltip =
    pos &&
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
    )

  if (attach && isValidElement(children)) {
    const child = children as ReactElement<Handlers>
    const p = child.props
    return (
      <>
        {cloneElement(child, {
          'aria-describedby': pos ? id : p['aria-describedby'],
          onMouseEnter: (e) => {
            p.onMouseEnter?.(e)
            show(e.currentTarget)
          },
          onMouseLeave: (e) => {
            p.onMouseLeave?.(e)
            hide()
          },
          onFocus: (e) => {
            p.onFocus?.(e)
            show(e.currentTarget)
          },
          onBlur: (e) => {
            p.onBlur?.(e)
            hide()
          },
        })}
        {tooltip}
      </>
    )
  }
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
      {tooltip}
    </>
  )
}
