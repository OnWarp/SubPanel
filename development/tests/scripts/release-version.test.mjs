import { describe, expect, it } from 'vitest'
import { formatVersion, nextVersion, singaporeDateParts } from '../../../scripts/release-version.mjs'
import { normalizeRelease } from '../../../shared/release.ts'

const parts = { year: '27', month: '01', day: '01' }

describe('Singapore release versions', () => {
  it('rolls over at 16:00 UTC, including the end of the year', () => {
    expect(singaporeDateParts(new Date('2026-12-31T15:59:59Z'))).toEqual({ year: '26', month: '12', day: '31' })
    expect(singaporeDateParts(new Date('2026-12-31T16:30:00Z'))).toEqual(parts)
    expect(formatVersion(parts, 12)).toBe('27.01.01.12')
  })

  it('uses the largest sequence across the supplied tags', () => {
    expect(nextVersion(parts, ['v27.01.01.3', 'v27.01.01.1', 'v27.01.01.3'])).toBe('27.01.01.4')
    expect(nextVersion(parts, ['v27.01.01.9', 'v27.01.01.10'])).toBe('27.01.01.11')
  })

  it('starts at one and ignores other dates and invalid tags', () => {
    expect(nextVersion(parts, [])).toBe('27.01.01.1')
    expect(nextVersion(parts, [
      'v26.12.31.20', 'v27.01.02.10', '27.01.01.9', 'v27.01.01.0', 'v27.01.01.09',
      'v27.01.01.next', 'v27.01.01.9^{}', 'v27.01.01.9-hotfix',
    ])).toBe('27.01.01.1')
  })
})

describe('release metadata', () => {
  it('uses development placeholders for missing and invalid inputs', () => {
    const dev = { version: 'dev', commit: 'dev', deployedAt: null }
    expect(normalizeRelease()).toEqual(dev)
    expect(normalizeRelease({
      APP_VERSION: 'dev-preview', APP_COMMIT: 'invalid', APP_DEPLOYED_AT: '2027-02-30T00:00:00.000Z',
    })).toEqual(dev)
  })

  it('preserves the release version, commit, and deployment time', () => {
    expect(normalizeRelease({
      APP_VERSION: '27.01.01.9',
      APP_COMMIT: 'abcdef123456',
      APP_DEPLOYED_AT: '2027-01-01T00:00:00.000Z',
    })).toEqual({ version: '27.01.01.9', commit: 'abcdef123456', deployedAt: '2027-01-01T00:00:00.000Z' })
  })
})
