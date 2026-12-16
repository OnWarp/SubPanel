import { execFile } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

// Seeds an email_verifications row whose HMAC matches the Worker SESSION_KEY.
// Registration still verifies the code. This does not skip the product check.
// The plaintext code is chosen by the fixture because local mail is not sent.

const execFileAsync = promisify(execFile)
const encoder = new TextEncoder()
const CODE_KEY_INFO = 'subpanel:email-verification-code:v1'

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  return new Uint8Array(Buffer.from(padded, 'base64'))
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

export async function hashVerificationCode(sessionKey: string, purpose: string, email: string, code: string): Promise<string> {
  const material = await crypto.subtle.importKey('raw', fromBase64Url(sessionKey), 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: encoder.encode('subpanel'),
    info: encoder.encode(CODE_KEY_INFO),
  }, material, 256)
  const key = await crypto.subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${purpose}:${email}:${code}`))
  return toBase64Url(new Uint8Array(signature))
}

function quote(value: string): string {
  if (!/^[A-Za-z0-9_.:@+-]+$/u.test(value)) throw new Error('拒绝写入含意外字符的验证码记录')
  return `'${value}'`
}

export async function seedRegisterVerification(email: string, code = '864209'): Promise<string> {
  const sessionKey = process.env.SESSION_KEY?.trim()
  if (!sessionKey) throw new Error('SESSION_KEY 未注入，无法种注册验证码')
  const normalized = email.trim().toLowerCase()
  const tokenHash = await hashVerificationCode(sessionKey, 'register', normalized, code)
  const now = new Date()
  const expires = new Date(now.getTime() + 10 * 60 * 1000).toISOString()
  const created = now.toISOString()
  const sql = [
    `DELETE FROM email_verifications WHERE email_normalized = ${quote(normalized)} AND purpose = 'register' AND consumed_at IS NULL;`,
    `INSERT INTO email_verifications (user_id, email, email_normalized, purpose, token_hash, expires_at, consumed_at, created_at)`,
    `VALUES (NULL, ${quote(normalized)}, ${quote(normalized)}, 'register', ${quote(tokenHash)}, ${quote(expires)}, NULL, ${quote(created)});`,
  ].join('\n')
  const directory = await mkdtemp(join(tmpdir(), 'subpanel-code-'))
  const file = join(directory, 'seed.sql')
  await writeFile(file, sql)
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
  const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  let lastError: unknown
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await execFileAsync(process.execPath, [
        wrangler, 'd1', 'execute', 'subpanel-d1', '--local', '--file', file,
      ], { cwd: root, env: process.env })
      return code
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
    }
  }
  throw lastError
}
