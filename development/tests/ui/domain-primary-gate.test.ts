import { describe, expect, it } from 'vitest'
import { canBePrimary, canToggleEnabled } from '../../../src/features/system/domain-settings/utils'
import type { DomainItem } from '../../../src/features/system/domain-settings/types'

// Regression cover for domain promotion: enabling a verified domain while
// another one is primary is the only way to make it promotable, so gating the
// enable control on `verified && enabled` left every non-primary domain
// permanently stuck.

function domain(overrides: Partial<DomainItem> = {}): DomainItem {
  return {
    id: 'dom_1',
    hostname: 'panel.example.com',
    purpose: 'panel',
    note: '',
    enabled: false,
    isPrimary: false,
    verificationStatus: 'verified',
    health: 'ok',
    verifiedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastCheckAt: null,
    lastCheckError: null,
    ...overrides,
  }
}

describe('domain enable control', () => {
  it('lets a verified, disabled, non-primary domain be enabled', () => {
    const candidate = domain({ enabled: false, isPrimary: false })
    expect(canToggleEnabled(candidate)).toBe(true)
    // It cannot become primary until it is enabled, which is exactly why the
    // enable control must stay reachable.
    expect(canBePrimary(candidate)).toBe(false)
  })

  it('keeps an unverified domain switched off', () => {
    expect(canToggleEnabled(domain({ verificationStatus: 'pending', enabled: false }))).toBe(false)
    expect(canToggleEnabled(domain({ verificationStatus: 'failed', enabled: false }))).toBe(false)
  })

  it('never toggles the primary domain off from the row control', () => {
    expect(canToggleEnabled(domain({ isPrimary: true, enabled: true }))).toBe(false)
  })

  it('allows disabling a verified non-primary domain', () => {
    expect(canToggleEnabled(domain({ enabled: true, verifiedAt: '2026-01-01T00:00:00.000Z' }))).toBe(true)
  })

  it('agrees with the primary eligibility rule once enabled', () => {
    const enabled = domain({ enabled: true })
    expect(canToggleEnabled(enabled)).toBe(true)
    expect(canBePrimary(enabled)).toBe(true)
  })
})
