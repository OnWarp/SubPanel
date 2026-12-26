import { useId, type ReactNode } from 'react'
import { SectionHeading } from './DataHeader'

export function SectionCard({ title, actions, filters, children }: {
  title?: string
  actions?: ReactNode
  /** Seated beside the title, e.g. a hint tip explaining the section. */
  filters?: ReactNode
  children: ReactNode
}) {
  const id = useId()
  return (
    <section className="content-section" aria-labelledby={title ? id : undefined}>
      {title || actions || filters ? <SectionHeading id={title ? id : undefined} title={title} filters={filters} actions={actions} /> : null}
      {children}
    </section>
  )
}

export { SectionCard as Section }
