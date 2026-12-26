import { useId, type ReactNode } from 'react'
import { SectionHeading } from './DataHeader'

export function SectionCard({ title, actions, children }: {
  title?: string
  actions?: ReactNode
  children: ReactNode
}) {
  const id = useId()
  return (
    <section className="content-section" aria-labelledby={title ? id : undefined}>
      {title || actions ? <SectionHeading id={title ? id : undefined} title={title} actions={actions} /> : null}
      {children}
    </section>
  )
}

export { SectionCard as Section }
