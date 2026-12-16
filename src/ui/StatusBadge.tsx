import { useContext, type ReactNode } from 'react'
import { DesktopAdminContext } from '../app/desktop-admin'

export type StatusBadgeTone = 'success' | 'warning' | 'danger' | 'info' | 'muted'
export type StatusBadgeSize = 'md' | 'sm' | 'xs'

type StatusBadgeProps = {
  tone: StatusBadgeTone
  size?: StatusBadgeSize
  children: ReactNode
}

export function StatusBadge({ tone, size = 'md', children }: StatusBadgeProps) {
  const desktopAdmin = useContext(DesktopAdminContext)
  const title = desktopAdmin && typeof children === 'string' ? children : undefined
  return (
    <span title={title} className={`sp-badge sp-badge-${tone} sp-badge-${size}`}>
      <span className="sp-badge-dot" aria-hidden="true" />
      {children}
    </span>
  )
}

