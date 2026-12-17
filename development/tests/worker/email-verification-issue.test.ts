import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setEmailVerificationDeliverer, type EmailVerificationMessage } from '../../../worker/accounts/email'
import {
  issueVerificationCode,
  setVerificationCodeSecret,
  verifyPendingVerification,
} from '../../../worker/accounts/email-verification'
import { normalizeEmail } from '../../../worker/accounts/schema'
import { ApiError } from '../../../worker/platform/api-error'
import { applyMigrations, emptyDatabase } from './d1'

// Regression cover for code issuance scoping: one pending row per
// (mailbox, purpose) is the invariant the verify paths rely on. A live
// register code used to be read back as the pending reset_password code,
// which swallowed the forgot-password issue behind the resend cooldown and
// let a submit verify against stale material.

const EMAIL = 'Owner@Example.COM'
const NORMALIZED = normalizeEmail(EMAIL)
const SECRET = 'c2VjcmV0LWtleS1mb3ItdGVzdHMtb25seS0wMDAwMDAwMDAwMDA='
const COOLDOWN_PASSED = '2000-01-01T00:00:00.000Z'

let delivered: EmailVerificationMessage[] = []

beforeEach(async () => {
  await emptyDatabase(env.DB)
  await applyMigrations(env.DB)
  setVerificationCodeSecret(SECRET)
  delivered = []
  setEmailVerificationDeliverer(async (message) => { delivered.push(message) })
})

afterEach(() => {
  setEmailVerificationDeliverer(null)
  setVerificationCodeSecret(null)
})

async function pendingRows(purpose: string) {
  const { results } = await env.DB.prepare(
    `SELECT id, email_normalized FROM email_verifications
     WHERE purpose = ? AND consumed_at IS NULL ORDER BY id`,
  ).bind(purpose).all<{ id: number; email_normalized: string }>()
  return results
}

// Move every pending row past the resend cooldown without touching its code.
async function agePastCooldown() {
  await env.DB.prepare('UPDATE email_verifications SET created_at = ?').bind(COOLDOWN_PASSED).run()
}

describe('verification code issuance is scoped to the mailbox and purpose', () => {
  it('issues a reset code for a mailbox that already holds an unconsumed register code', async () => {
    await issueVerificationCode(env.DB, { email: EMAIL, purpose: 'register' })
    expect(await pendingRows('register')).toHaveLength(1)

    // Same mailbox, different purpose: the live register row must not block
    // this issue behind its cooldown, and must not survive as a second pending
    // row that the verify path could read back instead of the new code.
    await expect(
      issueVerificationCode(env.DB, { email: EMAIL, purpose: 'reset_password' }),
    ).resolves.toMatchObject({ expiresAt: expect.any(String) })

    expect(await pendingRows('reset_password')).toHaveLength(1)
    expect(await pendingRows('register')).toHaveLength(0)
    expect(delivered.map(message => message.purpose)).toEqual(['register', 'reset_password'])
  })

  it('stores and matches the normalized mailbox so mixed-case input is one mailbox', async () => {
    await issueVerificationCode(env.DB, { email: '  Owner@Example.COM ', purpose: 'reset_password' })
    const rows = await pendingRows('reset_password')
    expect(rows).toHaveLength(1)
    expect(rows[0].email_normalized).toBe(NORMALIZED)
  })

  it('re-issues inside the cooldown window as CODE_TOO_SOON without stacking rows', async () => {
    await issueVerificationCode(env.DB, { email: EMAIL, purpose: 'register' })
    await expect(issueVerificationCode(env.DB, { email: EMAIL, purpose: 'register' })).rejects.toMatchObject({
      code: 'CODE_TOO_SOON',
    })
    expect(await pendingRows('register')).toHaveLength(1)
  })

  it('supersedes the previous code once the cooldown elapsed, leaving exactly one pending row', async () => {
    await issueVerificationCode(env.DB, { email: EMAIL, purpose: 'register' })
    const firstCode = delivered[0].code
    await agePastCooldown()
    await issueVerificationCode(env.DB, { email: EMAIL, purpose: 'register' })
    const secondCode = delivered[1].code

    expect(await pendingRows('register')).toHaveLength(1)
    // The latest row is the one the submit path reads, so the fresh code wins
    // and the superseded one can no longer be replayed.
    await expect(verifyPendingVerification(env.DB, { email: EMAIL, purpose: 'register', code: secondCode }))
      .resolves.toMatchObject({ ok: true })
    expect(secondCode === firstCode).toBe(false)
  })

  it('rejects a superseded code instead of reading a stale row', async () => {
    await issueVerificationCode(env.DB, { email: EMAIL, purpose: 'register' })
    const firstCode = delivered[0].code
    await agePastCooldown()
    await issueVerificationCode(env.DB, { email: EMAIL, purpose: 'register' })
    const stale = await verifyPendingVerification(env.DB, { email: EMAIL, purpose: 'register', code: firstCode })
    expect(stale.ok).toBe(false)
  })
})

describe('a code that never left the building is not reported as sent', () => {
  it('rolls the issued row back when the mail transport is unconfigured', async () => {
    // No deliverer and no SMTP/Resend credentials: the built-in transport
    // reports { ok: false }, so the issuance must not leave a live row behind
    // that blocks the resend cooldown with a code nobody received.
    setEmailVerificationDeliverer(null)
    const error = await issueVerificationCode(env.DB, { email: EMAIL, purpose: 'reset_password' })
      .catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe('MAIL_UNAVAILABLE')
    expect((error as ApiError).status).toBe(503)
    expect(await pendingRows('reset_password')).toHaveLength(0)
  })
})
