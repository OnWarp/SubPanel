// Per-account first-frame cache for the admin user-side settings page.
//
// The configuration itself lives in D1 (system_settings and friends), but
// every visit used to start from an empty state and show a loading frame
// until the document, the snapshot list and both embedded editors had each
// fetched their own endpoint. Cache the last server response per admin
// account and render from it on the first frame; the fresh response then
// corrects the page and re-syncs the cache. Keys carry the account id, so
// switching accounts never shows the previous account's configuration.
export type SettingsCacheKind =
  | 'admin-user-settings'
  | 'admin-user-settings-snapshots'
  | 'admin-user-navigation'
  | 'admin-home-shortcuts'

function cacheKey(kind: SettingsCacheKind, userId: string) {
  return `subpanel:${kind}:${encodeURIComponent(userId)}`
}

export function readSettingsCache<T>(
  kind: SettingsCacheKind,
  userId: string | undefined,
  validate: (value: unknown) => value is T,
): T | undefined {
  if (!userId) return undefined
  try {
    const raw = localStorage.getItem(cacheKey(kind, userId))
    if (!raw) return undefined
    const value: unknown = JSON.parse(raw)
    return validate(value) ? value : undefined
  } catch {
    return undefined
  }
}

export function writeSettingsCache(kind: SettingsCacheKind, userId: string | undefined, value: unknown) {
  if (!userId) return
  try {
    localStorage.setItem(cacheKey(kind, userId), JSON.stringify(value))
  } catch { /* storage unavailable */ }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Shape shared by the navigation and home-shortcuts editor configurations. */
export function isEditorConfiguration(value: unknown): value is {
  schemaVersion: number
  revision: number
  items: unknown
  defaultItems: unknown[]
  modules: Record<string, unknown>
} {
  return isRecord(value)
    && typeof value.schemaVersion === 'number'
    && typeof value.revision === 'number'
    && 'items' in value
    && Array.isArray(value.defaultItems)
    && isRecord(value.modules)
}
