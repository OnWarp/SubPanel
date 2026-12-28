import { useEffect, useRef, type ReactNode } from 'react'

export function SupplyFocus({ active, children }: { active: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'center' })
  }, [active])
  return active ? <div ref={ref} className="supply-focus">{children}</div> : children
}
