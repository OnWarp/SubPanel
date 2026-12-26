import { useEffect, useState } from 'react'
import { api } from './api'
import type { UserEffectiveSettings } from '../../shared/user-settings-registry'

export const userEffectiveSettingsPath = '/api/user/settings'

export type EffectiveSettingsState = {
  /** Undefined while loading or after a failed fetch; callers fail open (pages stay enabled). */
  settings: UserEffectiveSettings | undefined
  failed: boolean
}

// The effective settings live in D1 (system_settings), but every hook mount
// used to start empty and refetch: the shell, the router gate and the page
// each fired their own request, and gated pages showed a loading screen on
// every visit. Cache the last response per account (memory plus
// localStorage) and render from it on the first frame; one shared in-flight
// request per account then corrects it and re-syncs the cache. Keys carry
// the account id, so switching accounts never shows the previous settings.
function cacheKey(userId: string) {
  return `subpanel:user-effective-settings:${encodeURIComponent(userId)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function booleans(record: Record<string, unknown>, keys: readonly string[]) {
  return keys.every(key => typeof record[key] === 'boolean')
}

function isEffectiveSettings(value: unknown): value is UserEffectiveSettings {
  if (!isRecord(value) || typeof value.revision !== 'number') return false
  const { subscriptions, nodes, mine } = value
  return isRecord(subscriptions) && booleans(subscriptions, ['pageEnabled', 'showAggregate', 'showPerPlan'])
    && isRecord(nodes) && booleans(nodes, ['pageEnabled', 'allowViewSwitch'])
    && (nodes.defaultView === 'all' || nodes.defaultView === 'subscriptions')
    && isRecord(mine) && booleans(mine, [
      'showSubscriptionSummary', 'showRedeemEntry', 'showAppDownloadEntry',
      'showNotificationPrefsEntry', 'redeemAllowed', 'appDownloadsEnabled', 'userMailEnabled',
    ])
    && Array.isArray(mine.userMailItems)
    && mine.userMailItems.every(item => typeof item === 'string')
}

const memory = new Map<string, UserEffectiveSettings>()
const flights = new Map<string, Promise<UserEffectiveSettings>>()

function readCache(userId: string | undefined): UserEffectiveSettings | undefined {
  if (!userId) return undefined
  const known = memory.get(userId)
  if (known) return known
  try {
    const raw = localStorage.getItem(cacheKey(userId))
    if (!raw) return undefined
    const value: unknown = JSON.parse(raw)
    if (!isEffectiveSettings(value)) return undefined
    memory.set(userId, value)
    return value
  } catch {
    return undefined
  }
}

function writeCache(userId: string, settings: UserEffectiveSettings) {
  memory.set(userId, settings)
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify(settings))
  } catch { /* storage unavailable */ }
}

function fetchSettings(userId: string): Promise<UserEffectiveSettings> {
  let flight = flights.get(userId)
  if (!flight) {
    flight = api<UserEffectiveSettings>(userEffectiveSettingsPath, { cache: 'no-store' })
      .then(settings => {
        if (isEffectiveSettings(settings)) writeCache(userId, settings)
        return settings
      })
      .finally(() => {
        if (flights.get(userId) === flight) flights.delete(userId)
      })
    flights.set(userId, flight)
  }
  return flight
}

// Effective user-side page settings (plan §4.3: render-only fields).
export function useUserEffectiveSettings(userId: string | undefined): EffectiveSettingsState {
  const [state, setState] = useState<{ userId: string | undefined } & EffectiveSettingsState>(
    () => ({ userId, settings: readCache(userId), failed: false }),
  )
  // Account switch without a remount: fall back to the new account's own
  // cache on the first frame instead of the previous account's settings.
  if (state.userId !== userId) {
    setState({ userId, settings: readCache(userId), failed: false })
  }
  useEffect(() => {
    if (!userId) return
    let cancelled = false
    void fetchSettings(userId)
      .then(settings => { if (!cancelled) setState({ userId, settings, failed: false }) })
      .catch(() => {
        // Keep the cached settings on a failed revalidation; only a fetch
        // with nothing cached counts as failed (callers fail open).
        if (!cancelled) setState(current => current.userId === userId && current.settings
          ? current
          : { userId, settings: undefined, failed: true })
      })
    return () => { cancelled = true }
  }, [userId])
  return state.userId === userId ? state : { settings: readCache(userId), failed: false }
}

export function userPageEnabled(settings: UserEffectiveSettings | undefined, page: 'subscriptions' | 'nodes'): boolean {
  return settings?.[page].pageEnabled !== false
}

// Site-wide redemption policy (plan §2 public features). Missing settings keep
// the entry visible; the server still rejects the request when disabled.
export function useRedeemAllowed(userId: string | undefined): boolean {
  const { settings } = useUserEffectiveSettings(userId)
  return settings?.mine.redeemAllowed !== false
}
