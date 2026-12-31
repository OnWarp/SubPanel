import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import type { AppDatabase } from '../db/db.js'
import { fromBase64Url, signHmac, toBase64Url, verifyHmac } from '../platform/crypto.js'
import { userIdSchema, type User } from './schema.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
export const SESSION_COOKIE = 'subpanel_session'
export const SESSION_TTL_SECONDS = 24 * 60 * 60

const sessionPayloadSchema = z.object({
  version: z.literal(1),
  subject: userIdSchema,
  role: z.enum(['admin', 'user']),
  sessionVersion: z.number().int().nonnegative(),
  // F13: random per-session id recorded in revoked_sessions on logout.
  // Required since the low-residual batch: tokens issued before that deploy
  // carry no sid and fail this parse, so every pre-deploy session is retired
  // at once and its holder must log in again.
  sid: z.string().min(1),
  issuedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
})

export type SessionPayload = z.infer<typeof sessionPayloadSchema>

export async function createSessionToken(
  user: User,
  sessionKey: string,
  nowSeconds = Math.floor(Date.now() / 1_000),
  db?: AppDatabase,
): Promise<string> {
  const payload: SessionPayload = {
    version: 1,
    subject: user.id,
    role: user.role,
    sessionVersion: user.sessionVersion,
    sid: crypto.randomUUID(),
    issuedAt: nowSeconds,
    expiresAt: nowSeconds + SESSION_TTL_SECONDS,
  }
  const encoded = toBase64Url(encoder.encode(JSON.stringify(payload)))
  const token = `${encoded}.${await signHmac(encoded, sessionKey)}`
  if (db && user.role === 'admin') {
    await db.prepare('INSERT INTO admin_sessions (id, user_id, session_version, issued_at, expires_at) VALUES (?,?,?,?,?)')
      .bind(payload.sid, payload.subject, payload.sessionVersion, payload.issuedAt, payload.expiresAt).run()
  }
  return token
}

export async function verifySessionToken(
  token: string,
  sessionKey: string,
  nowSeconds = Math.floor(Date.now() / 1_000),
): Promise<SessionPayload | null> {
  const [encoded, signature, extra] = token.split('.')
  if (!encoded || !signature || extra || !(await verifyHmac(encoded, signature, sessionKey))) return null
  try {
    const payload = sessionPayloadSchema.parse(JSON.parse(decoder.decode(fromBase64Url(encoded))))
    return payload.expiresAt > nowSeconds ? payload : null
  } catch {
    return null
  }
}

export const readSessionCookie = (c: Context<AppEnv>): string | undefined => getCookie(c, SESSION_COOKIE)

export function setSessionCookie(c: Context<AppEnv>, token: string): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  })
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
}

// F13: server-side revocation record for one session id. expires_at carries
// the session's own expiry (migration 0070) so the record lives at least as
// long as the revoked session could still be valid, and the N08 retention
// sweep can later remove it. The account-level session_version remains the
// global boundary.
export async function revokeSessionRecord(db: AppDatabase, payload: SessionPayload, nowIso: string): Promise<void> {
  await db
    .prepare('INSERT OR IGNORE INTO revoked_sessions (session_id, user_id, revoked_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(payload.sid, payload.subject, nowIso, new Date(payload.expiresAt * 1_000).toISOString())
    .run()
}

export async function sessionRevoked(db: AppDatabase, sid: string): Promise<boolean> {
  try {
    const row = await db
      .prepare('SELECT 1 AS found FROM revoked_sessions WHERE session_id = ? LIMIT 1')
      .bind(sid)
      .first<{ found: number }>()
    return row !== null
  } catch {
    // F13 fail-closed: a revocation lookup that errors (including D1 jitter
    // or a missing table) must not silently wave a possibly-revoked session
    // through. The cost is a transient false positive — a valid session is
    // rejected for the duration of the error and its holder logs in again —
    // which is availability-only and self-healing, versus fail-open letting
    // a copied cookie survive logout, which is the exact F13 threat.
    return true
  }
}
