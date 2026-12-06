import { Home, Network, Download, BookOpen, Bell, LifeBuoy, UserRound, ExternalLink, Rss } from 'lucide-react'
import type { ComponentType } from 'react'

export type HomeShortcutType = 'internal' | 'external'

export type HomeShortcutItem = {
  id: string
  type: HomeShortcutType
  enabled: boolean
  /** For internal: destination ID from registry. For external: full HTTPS URL. */
  target: string
  /** Override label (internal) or required label (external). */
  label?: string
  /** Icon name from the allowed set (external only; internal uses registry icon). */
  icon?: HomeShortcutIconName
}

export type HomeShortcutIconName =
  | 'home'
  | 'network'
  | 'download'
  | 'book-open'
  | 'bell'
  | 'life-buoy'
  | 'user-round'
  | 'rss'
  | 'external-link'

const iconMap: Record<HomeShortcutIconName, ComponentType<{ size?: number; 'aria-hidden'?: boolean }>> = {
  home: Home,
  network: Network,
  download: Download,
  'book-open': BookOpen,
  bell: Bell,
  'life-buoy': LifeBuoy,
  'user-round': UserRound,
  rss: Rss,
  'external-link': ExternalLink,
}

export function getHomeShortcutIcon(name: HomeShortcutIconName) {
  return iconMap[name]
}

export const homeShortcutIconNames: readonly HomeShortcutIconName[] = [
  'home', 'network', 'download', 'book-open', 'bell', 'life-buoy', 'user-round', 'rss', 'external-link',
] as const

// Internal destinations that can be used as shortcuts.
// Mirrors userDestinationMap but excludes 'home' (self-reference) and 'me' (profile, not a shortcut target).
export const homeShortcutDestinationIds = [
  'subscriptions',
  'nodes',
  'notices',
  'tickets',
  'knowledge',
  'downloads',
] as const

export type HomeShortcutDestinationId = typeof homeShortcutDestinationIds[number]

export const defaultHomeShortcuts: readonly HomeShortcutItem[] = [
  { id: 'nodes', type: 'internal', enabled: true, target: 'nodes' },
  { id: 'downloads', type: 'internal', enabled: true, target: 'downloads' },
] as const

export function isHomeShortcutDestinationId(value: unknown): value is HomeShortcutDestinationId {
  return homeShortcutDestinationIds.some(id => id === value)
}

export function validateHomeShortcutItems(items: unknown): items is HomeShortcutItem[] {
  if (!Array.isArray(items)) return false
  if (items.length > 6) return false
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== 'object') return false
    const { id, type, enabled, target, label, icon } = item as Record<string, unknown>
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) return false
    if (seen.has(id)) return false
    seen.add(id)
    if (type !== 'internal' && type !== 'external') return false
    if (typeof enabled !== 'boolean') return false
    if (type === 'internal') {
      if (!isHomeShortcutDestinationId(target)) return false
      if (label !== undefined && (typeof label !== 'string' || label.trim().length === 0 || label.length > 32)) return false
      if (icon !== undefined) return false
    } else {
      if (typeof target !== 'string') return false
      try {
        const url = new URL(target)
        if (url.protocol !== 'https:') return false
        if (url.username || url.password) return false
      } catch {
        return false
      }
      if (typeof label !== 'string' || label.trim().length === 0 || label.length > 32) return false
      if (icon !== undefined && (typeof icon !== 'string' || !homeShortcutIconNames.includes(icon as HomeShortcutIconName))) {
        return false
      }
    }
  }
  return true
}

export function filterVisibleShortcuts(
  items: readonly HomeShortcutItem[],
  capabilities: { downloads: boolean; knowledge: boolean; nodes?: boolean; subscriptions?: boolean },
): HomeShortcutItem[] {
  return items
    .filter(item => item.enabled)
    .filter(item => {
      if (item.type !== 'internal') return true
      if (item.target === 'downloads') return capabilities.downloads
      if (item.target === 'knowledge') return capabilities.knowledge
      // Page switches are optional so existing callers stay source-compatible;
      // a missing flag means the page is enabled.
      if (item.target === 'nodes') return capabilities.nodes !== false
      if (item.target === 'subscriptions') return capabilities.subscriptions !== false
      return true
    })
}