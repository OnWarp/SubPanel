import { domainPatch, proofSchema } from './admin-schemas.js'
import { domainsList, domainsCreate, domainsUpdate, domainsDelete, domainsChallenge, domainsVerify, domainsPrimary, platformsList, platformsUpdate } from './admin-actions.js'
import { domainRestrictionUpdate } from '../accounts/registration-actions.js'
import { executeWebAction } from '../admin/actions/web.js'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import { readCryptoMaterial } from '../platform/crypto.js'
import { logAudit } from '../admin/audit.js'
import { DomainService, type DomainBinding, type DomainKind } from './domain-service.js'
import { listEnabledPlatforms, validatePlatformEntries } from './service.js'
import { requestHost } from './host-gate.js'
import { executeWebAction } from '../admin/actions/web.js'
import { checkDomain, configureDomains, platformInventory, removalTicket, retireDomain } from './configuration-admin-actions.js'
import { configurationSchema } from './admin-contract.js'
import { platformDomainAdapter } from './platform-adapter.js'
import { DOMAIN_VERIFY_PATH } from './verification-contract.js'
import { allowDomainProbe, createDomainProof, getOrCreateInstanceId } from './verification.js'

function kindFromParam(c: Context<AppEnv>): DomainKind {
  const kind = c.req.param('kind')
  if (kind === 'panel' || kind === 'subscription') return kind
  throw apiError(404, 'NOT_FOUND', '域名不存在')
}

function domainIdFromParam(c: Context<AppEnv>): string {
  const id = c.req.param('id') ?? ''
  if (!/^dom_[A-Za-z0-9_-]+$/.test(id)) throw apiError(404, 'NOT_FOUND', '域名不存在')
  return id
}

const createDomainSchema = z.object({
  hostname: z.unknown(),
  note: z.string().max(200).optional(),
}).strict()

const patchDomainSchema = z.strictObject({
  ...domainPatch.shape,
  accessScope: z.enum(['panel', 'subscription', 'both']).optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required')

const challengeBodySchema = z.object({
  method: z.enum(['http', 'dns_txt', 'platform']).optional(),
}).strict()

const removalBodySchema = z.object({
  ticket: z.string().min(1).max(800),
}).strict()

function platformEnv(env: Env) {
  const source = env as Env & { PLATFORM_DOMAIN_API_TOKEN?: string; PLATFORM_DOMAIN_ZONE_ID?: string }
  return {
    PLATFORM_DOMAIN_API_TOKEN: source.PLATFORM_DOMAIN_API_TOKEN,
    PLATFORM_DOMAIN_ZONE_ID: source.PLATFORM_DOMAIN_ZONE_ID,
  }
}

function wantsJson(c: Context<AppEnv>): boolean {
  return (c.req.header('content-type') ?? '').toLowerCase().includes('application/json')
}

const restrictionSchema = z.object({ enabled: z.boolean() }).strict()

// Shape only: the body must be an object with a platforms array. Every
// entry is validated by updatePlatformSettings, which reports 400 naming
// the field and platform key. A non-object body or a non-array platforms
// list is malformed input and keeps the shared 422 validation response.
const platformSettingsSchema = z.object({
  platforms: z.array(z.unknown()),
}).strict()

export const adminDomainRoutes = new Hono<AppEnv>()

function auditDomain(c: Context<AppEnv>, action: string, before: DomainBinding, after: DomainBinding,
  detail: Record<string, unknown> = {}) {
  return logAudit(c.env.DB, c.get('principal').id, 'domain.' + action, 'domain_binding', after.id, {
    purpose: after.purpose, hostname: after.hostname, before, after, ...detail,
  })
}

adminDomainRoutes.get('/system/domains', async (c) => {
  const purpose = c.req.query('purpose')
  if (purpose !== undefined && purpose !== 'panel' && purpose !== 'subscription') {
    throw apiError(400, 'REQUEST_INVALID', '域名用途无效')
  }
  return c.json(await executeWebAction(c, domainsList, { purpose }))
})

adminDomainRoutes.get('/system/domains/platform-inventory', async (c) =>
  c.json(await executeWebAction(c, platformInventory, {})))

adminDomainRoutes.patch('/system/domains/configuration', async (c) =>
  c.json(await executeWebAction(c, configureDomains, await readJson(c, configurationSchema))))

adminDomainRoutes.post('/system/domains/:kind', async (c) => {
  const purpose = kindFromParam(c)
  const input = await readJson(c, createDomainSchema)
  if (typeof input.hostname !== 'string') throw apiError(400, 'INVALID_HOSTNAME', '域名格式无效')
  return c.json(await executeWebAction(c, domainsCreate, { ...input, purpose, key: crypto.randomUUID() }), 201)
})

adminDomainRoutes.patch('/system/domains/:kind/:id', async c => {
  const { accessScope, ...patch } = await readJson(c, patchDomainSchema)
  return c.json(await executeWebAction(c, domainsUpdate, {
    purpose: kindFromParam(c), id: domainIdFromParam(c), ...patch,
  }, undefined, undefined, { accessScope }))
})

adminDomainRoutes.delete('/system/domains/:kind/:id', async c => {
  const ticket = wantsJson(c) ? (await readJson(c, removalBodySchema)).ticket : undefined
  const { sessionKey } = await readCryptoMaterial(c.env.DATA, c.env)
  await executeWebAction(c, domainsDelete, { purpose: kindFromParam(c), id: domainIdFromParam(c) },
    undefined, undefined, { requestHost: await requestHost(c), ticket, adminId: c.get('principal').id, sessionKey })
  return c.body(null, 204)
})

adminDomainRoutes.post('/system/domains/:kind/:id/challenge', async c => {
  const { method } = wantsJson(c) ? await readJson(c, challengeBodySchema) : {}
  return c.json(await executeWebAction(c, domainsChallenge, {
    purpose: kindFromParam(c), id: domainIdFromParam(c), key: crypto.randomUUID(),
  }, undefined, undefined, method), 200, { 'Cache-Control': 'no-store' })
})

const verifySchema = z.union([
  z.object({ proof: proofSchema }).strict(),
  z.object({ challengeId: z.uuid(), reason: z.literal('PROBE_FAILED') }).strict(),
])
const malformedProofSchema = z.object({
  proof: z.object({ challengeId: z.uuid() }),
})

adminDomainRoutes.post('/system/domains/:kind/:id/verify', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const raw = await readJson(c, z.unknown()).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === 'INVALID_JSON') return null
    throw error
  })
  const parsed = verifySchema.safeParse(raw)
  const malformed = malformedProofSchema.safeParse(raw)
  const input = parsed.success ? parsed.data : { challengeId: malformed.data?.proof.challengeId }
  const adapter = platformDomainAdapter(platformEnv(c.env))
  return c.json(await executeWebAction(c, domainsVerify, { purpose, id, ...input }, undefined, undefined, {
    confirmPlatform: async (hostname: string) => adapter.available && (await adapter.listHostnames()).includes(hostname),
  }))
})

adminDomainRoutes.post('/system/domains/:kind/:id/check', async (c) =>
  c.json(await executeWebAction(c, checkDomain, { purpose: kindFromParam(c), id: domainIdFromParam(c) })))

adminDomainRoutes.post('/system/domains/:kind/:id/removal-ticket', async (c) =>
  c.json(await executeWebAction(c, removalTicket, { purpose: kindFromParam(c), id: domainIdFromParam(c) })))

adminDomainRoutes.post('/system/domains/:kind/:id/retire', async (c) =>
  c.json(await executeWebAction(c, retireDomain, { purpose: kindFromParam(c), id: domainIdFromParam(c) })))

adminDomainRoutes.post('/system/domains/:kind/:id/primary', async c =>
  c.json(await executeWebAction(c, domainsPrimary, { purpose: kindFromParam(c), id: domainIdFromParam(c) })))

adminDomainRoutes.put('/system/domain-restriction', async c =>
  c.json(await executeWebAction(c, domainRestrictionUpdate, await readJson(c, restrictionSchema))))

adminDomainRoutes.get('/system/subscription-platforms', async c =>
  c.json(await executeWebAction(c, platformsList, {})))

adminDomainRoutes.put('/system/subscription-platforms', async c => {
  const { platforms } = await readJson(c, platformSettingsSchema)
  return c.json(await executeWebAction(c, platformsUpdate, { platforms: validatePlatformEntries(platforms) }))
})

export const userDomainRoutes = new Hono<AppEnv>()

userDomainRoutes.get('/subscription-platforms', async (c) => {
  const platforms = await listEnabledPlatforms(c.env.DB)
  return c.json({
    platforms: platforms.map((entry) => ({ platform: entry.platform, displayName: entry.displayName })),
  })
})

export const publicSystemRoutes = new Hono<AppEnv>()

// Public deployment identity for domain verification (plan §7.3). Returns
// no user data; the value is also what the admin domain list works with.
publicSystemRoutes.get('/system/instance', async (c) => {
  const instanceId = await getOrCreateInstanceId(c.env.DB)
  return c.json({ instanceId }, 200, { 'Access-Control-Allow-Origin': '*' })
})

export const domainProbeRoutes = new Hono<AppEnv>()

domainProbeRoutes.get(DOMAIN_VERIFY_PATH, async (c) => {
  c.header('Cache-Control', 'no-store')
  const hostname = await requestHost(c)
  const { search } = new URL(c.req.url)
  const nonce = /^\?challenge=([A-Za-z0-9_-]{43})$/u.exec(search)?.[1]
  if (!nonce || c.req.raw.body || c.req.header('Transfer-Encoding') || Number(c.req.header('Content-Length')) > 0) {
    return c.notFound()
  }
  const address = c.req.header('CF-Connecting-IP') ?? 'no-edge-address'
  if (!await allowDomainProbe(c.env.DB, address)) return c.notFound()
  const proof = await createDomainProof(c.env, hostname, nonce).catch(() => null)
  if (!proof) return c.notFound()
  return c.json(proof, 200, { 'Access-Control-Allow-Origin': '*' })
})
