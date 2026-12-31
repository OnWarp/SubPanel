import { matchPath } from 'react-router-dom'
import { upstreamSourcesPath } from './navigation'

const adminAliases = [
  ['/dashboard', '/admin'],
  ['/catalog', '/admin/nodes'],
  ['/catalog/nodes', '/admin/nodes'],
  ['/catalog/apps', '/admin/downloads'],
  ['/operations', '/admin/upstream'],
  ['/operations/providers', '/admin/upstream'],
  ['/operations/notices', '/admin/notices'],
  ['/operations/distribution', '/admin/distribution'],
  ['/delivery/templates', '/admin/plans'],
  ['/delivery/redemptions', '/admin/redeem-codes'],
  ['/delivery/tickets/:id?', '/admin/tickets'],
  ['/plans/:id?', '/admin/plans'],
  ['/users/:id?', '/admin/users'],
  ['/invites', '/admin/users/invites'],
  ['/kb/manage', '/admin/knowledge'],
  ['/activity-events/:id?', '/admin/activity'],
  ['/audit-logs', '/admin/audit'],
  ['/notifications/deliveries', '/admin/notifications'],
  ['/notifications/:tab?', '/admin/notifications'],
  ['/admin/notifications/deliveries', '/admin/notifications'],
] as const

const legacySettings: Record<string, string> = {
  registration: '/admin/settings/registration',
  site: '/admin/settings/site',
  mail: '/admin/settings/mail',
  'admin-mail': '/admin/settings/mail',
  'user-settings': '/admin/settings/users',
  'user-navigation': '/admin/settings/users',
  'home-shortcuts': '/admin/settings/users#user-settings-home',
  agent: '/admin/settings/mcp',
  status: '/admin',
  notifications: '/admin/notifications',
  domain: '/admin/distribution',
  distribution: '/admin/distribution',
  'app-downloads': '/admin/downloads',
  notices: '/admin/notices',
  templates: '/admin/plans',
}

type PageLocation = { pathname: string; search: string; hash: string }

export function legacyAdminPage({ pathname, search, hash }: PageLocation) {
  if (matchPath('/catalog/sources', pathname)) return upstreamSourcesPath(search) + hash

  const settings = matchPath('/system/:section?', pathname) ?? matchPath('/admin/settings', pathname)
  if (settings) {
    const query = new URLSearchParams(search)
    const { section } = settings.params
    const legacyQuery = query.get('section') ?? query.get('tab')
    const legacy = legacyQuery ?? hash.slice(1)
    const requested = section ?? legacy
    const shortcut = section === 'user-settings' && legacy === 'home-shortcuts'
    const panelDomains = section === 'distribution' && query.get('domainKind') === 'panel'
    const valid = Object.hasOwn(legacySettings, requested)
    const target = panelDomains ? '/admin/settings/site'
      : shortcut ? legacySettings['home-shortcuts']
      : valid ? legacySettings[requested] : legacySettings.registration

    if (!section || !['site', 'registration', 'mail', 'user-settings', 'agent'].includes(section) || shortcut) {
      query.delete('section')
      query.delete('tab')
    }
    if (panelDomains) {
      query.delete('domainKind')
      query.set('siteTab', 'domains')
    }
    const [path, anchor] = target.split('#')
    const consumedHash = !section && legacyQuery === null && valid
    return path + (query.size ? '?' + query : '') + (anchor ? '#' + anchor : consumedHash ? '' : hash)
  }

  for (const [from, to] of adminAliases) {
    if (!matchPath(from, pathname)) continue
    // Preserve the original encoding of a dynamic segment when moving a deep link.
    const separator = from.indexOf('/:')
    const suffix = separator === -1 ? '' : pathname.slice(separator)
    const target = to + suffix
    if (matchPath('/admin/users', target)) {
      const query = new URLSearchParams(search)
      if (query.get('panel') === 'codes') {
        query.delete('panel')
        return '/admin/redeem-codes' + (query.size ? '?' + query : '') + hash
      }
    }
    return target + search + hash
  }
}

export function legacyUserPage({ pathname, search, hash }: PageLocation) {
  if (matchPath('/apps', pathname)) return '/downloads' + search + hash
  if (matchPath('/kb/:id?', pathname)) return '/knowledge' + pathname.slice('/kb'.length) + search + hash
  if (matchPath('/me/subscription', pathname) || matchPath('/me/subscriptions', pathname)) return '/subscriptions' + search + hash
  if (matchPath('/me/redemption', pathname)) return '/me/plans' + search + hash
}
