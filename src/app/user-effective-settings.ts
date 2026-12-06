import { useEffect, useState } from 'react'
import { api } from './api'
import type { UserEffectiveSettings } from '../../shared/user-settings-registry'

export const userEffectiveSettingsPath = '/api/user/settings'

export type { UserEffectiveSettings }

export type EffectiveSettingsState = {
  /** Undefined while loading or after a failed fetch; callers fail open (pages stay enabled). */
  settings: UserEffectiveSettings | undefined
  failed: boolean
}

// Effective user-side page settings (plan §4.3: render-only fields).
export function useUserEffectiveSettings(userId: string | undefined): EffectiveSettingsState {
  const [state, setState] = useState<EffectiveSettingsState>({ settings: undefined, failed: false })
  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    void api<UserEffectiveSettings>(userEffectiveSettingsPath, { signal: controller.signal, cache: 'no-store' })
      .then(settings => { if (!controller.signal.aborted) setState({ settings, failed: false }) })
      .catch(() => { if (!controller.signal.aborted) setState({ settings: undefined, failed: true }) })
    return () => controller.abort()
  }, [userId])
  return state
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
