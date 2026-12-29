import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

type EmptyStateProps = {
  icon?: LucideIcon
  title: string
  description?: ReactNode
  children?: ReactNode
  onReset?: () => void
}

export function EmptyState({ icon: Icon, title, description, children, onReset }: EmptyStateProps) {
  return (
    <div className="empty-state" data-empty={onReset ? 'filtered' : 'records'}>
      {Icon ? <span className="sp-empty-icon" aria-hidden="true"><Icon size={24} /></span> : null}
      <p className="sp-empty-title">{title}</p>
      {description ? <p className="sp-empty-description">{description}</p> : null}
      {onReset || children ? <div className="sp-empty-actions">
        {onReset ? <button className="button secondary" type="button" onClick={onReset}>重置筛选</button> : children}
      </div> : null}
    </div>
  )
}
