import { Link } from 'react-router-dom'
import { activeUserMobileDestination, type resolveUserNavigation } from './user-destinations'

export function UserMobileDock({ dock, path = '/home', isMobile, preview = false }: {
  dock: ReturnType<typeof resolveUserNavigation>['dock']; path?: string; isMobile?: boolean; preview?: boolean
}) {
  const current = activeUserMobileDestination(path, dock)
  return (
    <nav className={preview ? 'user-navigation-preview nav-dock' : 'dock nav-dock'} aria-label={preview ? '底栏预览' : '快捷导航'}>
      {dock.map(({ id, to, label, icon: Icon }) => {
        const className = `dock-item nav-dock-item${current === id ? ' active' : ''}`
        const content = <><Icon aria-hidden="true" size={23} /><span>{label}</span></>
        return preview
          ? <span key={id} data-long={label.length > 2 || undefined} className={className}>{content}</span>
          : <Link key={id} data-long={label.length > 2 || undefined} to={to} className={className} aria-current={isMobile && current === id ? 'page' : undefined}>{content}</Link>
      })}
    </nav>
  )
}
