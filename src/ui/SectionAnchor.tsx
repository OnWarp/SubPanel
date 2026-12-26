import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'

type Anchor = { query: string; id?: never } | { id: string; query?: never }

/** Keep incoming tab URLs working without storing any selection state. */
export function SectionAnchor({ query, id, children, className = '' }: Anchor & {
  children: ReactNode
  className?: string
}) {
  const { search, hash } = useLocation()
  const ref = useRef<HTMLDivElement>(null)
  const [key, value] = query?.split('=') ?? []
  const selected = query ? new URLSearchParams(search).get(key) === value : hash === '#' + id

  useLayoutEffect(() => {
    const target = ref.current
    if (!selected || !target) return
    const reveal = () => target.scrollIntoView({ block: 'start' })
    reveal()
    // Earlier cards can grow after their requests finish. Stop tracking as
    // soon as the reader starts navigating or editing the page.
    const observer = new ResizeObserver(reveal)
    observer.observe(target.closest('.content-page') ?? target)
    const stop = () => {
      observer.disconnect()
      for (const event of events) window.removeEventListener(event, stop, true)
    }
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown']
    for (const event of events) window.addEventListener(event, stop, true)
    return stop
  }, [selected])

  return <div ref={ref} id={id ?? query} data-anchor={query} className={`content-stack ${className}`}>{children}</div>
}
