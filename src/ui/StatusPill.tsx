import { useContext, type ReactNode } from 'react'
import { DesktopAdminContext } from '../app/desktop-admin'

type StatusPillProps = { tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral'; children: ReactNode }

export function StatusPill({ tone, children }: StatusPillProps) {
  const desktopAdmin = useContext(DesktopAdminContext)
  const title = desktopAdmin && typeof children === 'string' ? children : undefined
  return <span title={title} className={`sp-status-pill sp-status-pill-${tone}`}><span className="sp-badge-dot" aria-hidden="true" />{children}</span>
}
