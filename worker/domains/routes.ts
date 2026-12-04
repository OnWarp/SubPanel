import { Hono } from 'hono'
import type { Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import { readCryptoMaterial } from '../platform/crypto.js'
import { logAudit } from '../admin/audit.js'
import {
  DomainService,
  getDomainRestrictionEnabled,
  putDomainRestrictionEnabled,
  type AccessScope,
  type DomainBinding,
  type DomainKind,
} from './domain-service.js'
import { listEnabledPlatforms, listPlatformSettings, updatePlatformSettings } from './service.js'
import { requestHost } from './host-gate.js'
import { resolveAddresses } from './dns-txt.js'
import { platformDomainAdapter } from './platform-adapter.js'
import { DOMAIN_VERIFY_PATH } from './verification-contract.js'
import {
  allowDomainProbe,
  createDomainProof,
  getOrCreateInstanceId,
  issueDomainChallenge,
  verifyDomain,
  type ChallengeMethod,
} from './verification.js'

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

const patchDomainSchema = z.object({
  note: z.string().max(200).optional(),
  enabled: z.boolean().optional(),
  accessScope: z.enum(['panel', 'subscription', 'both']).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required')

const configurationSchema = z.object({
  version: z.number().int().nonnegative(),
  enabledIds: z.array(z.string().regex(/^dom_[A-Za-z0-9_-]+$/u)).min(1).max(50),
  primaryDomainId: z.string().regex(/^dom_[A-Za-z0-9_-]+$/u),
  subscriptionDomainId: z.string().regex(/^dom_[A-Za-z0-9_-]+$/u),
}).strict()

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

function auditDomain(c: Context<AppEnv>, action: string, before: DomainBinding | null, after: DomainBinding | null,
  detail: Record<string, unknown> = {}) {
  const domain = after ?? before!
  return logAudit(c.env.DB, c.get('principal').id, `domain.${action}`, 'domain_binding', domain.id, {
    purpose: domain.purpose, hostname: domain.hostname, before, after, ...detail,
  })
}

adminDomainRoutes.get('/system/domains', async (c) => {
  const purpose = c.req.query('purpose')
  const service = new DomainService(c.env.DB)
  if (purpose !== undefined) {
    if (purpose !== 'panel' && purpose !== 'subscription') throw apiError(400, 'REQUEST_INVALID', '域名用途无效')
    return c.json({ domains: await service.list(purpose) })
  }
  const [panel, subscription, restrictionEnabled] = await Promise.all([
    service.list('panel'), service.list('subscription'), getDomainRestrictionEnabled(c.env.DB),
  ])
  return c.json({
    panel,
    subscription,
    primaryPanelDomainId: panel.find(domain => domain.isPrimary)?.id ?? null,
    primarySubscriptionDomainId: subscription.find(domain => domain.isPrimary)?.id ?? null,
    restrictionEnabled,
  })
})

adminDomainRoutes.get('/system/domains/platform-inventory', async (c) => {
  const adapter = platformDomainAdapter(platformEnv(c.env))
  return c.json({
    available: adapter.available,
    hostnames: adapter.available ? await adapter.listHostnames() : [],
  })
})

adminDomainRoutes.patch('/system/domains/configuration', async (c) => {
  const input = await readJson(c, configurationSchema)
  const result = await new DomainService(c.env.DB).configure(c.get('principal').id, input)
  await logAudit(c.env.DB, c.get('principal').id, 'domain.configure', 'site_settings', 'default', {
    version: result.version,
    primaryPanelDomainId: result.primaryPanelDomainId,
    primarySubscriptionDomainId: result.primarySubscriptionDomainId,
    enabledIds: input.enabledIds,
    warnings: result.warnings,
  })
  return c.json(result)
})

adminDomainRoutes.post('/system/domains/:kind', async (c) => {
  const purpose = kindFromParam(c)
  const input = await readJson(c, createDomainSchema)
  if (typeof input.hostname !== 'string') throw apiError(400, 'INVALID_HOSTNAME', '域名格式无效')
  const domain = await new DomainService(c.env.DB).create(purpose, { ...input, hostname: input.hostname })
  await auditDomain(c, 'create', null, domain)
  return c.json({ domain }, 201)
})

adminDomainRoutes.patch('/system/domains/:kind/:id', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const input = await readJson(c, patchDomainSchema)
  const service = new DomainService(c.env.DB)
  const before = await service.get(purpose, id)
  if (input.accessScope) await service.setAccessScope(purpose, id, input.accessScope as AccessScope)
  const hasBindingPatch = input.note !== undefined || input.enabled !== undefined
  const result = hasBindingPatch
    ? await service.update(purpose, id, { note: input.note, enabled: input.enabled })
    : { domain: await service.get(purpose, id), autoPrimary: false as const, warning: undefined }
  await auditDomain(c, 'update', before, result.domain, { autoPrimary: result.autoPrimary, warning: result.warning })
  return c.json(result)
})

adminDomainRoutes.delete('/system/domains/:kind/:id', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const service = new DomainService(c.env.DB)
  const before = await service.get(purpose, id)
  const ticket = wantsJson(c) ? (await readJson(c, removalBodySchema)).ticket : undefined
  const { sessionKey } = await readCryptoMaterial(c.env.DATA, c.env)
  await service.delete(purpose, id, {
    requestHost: await requestHost(c),
    ticket,
    adminId: c.get('principal').id,
    sessionKey,
  })
  await auditDomain(c, 'delete', before, null)
  return c.body(null, 204)
})

adminDomainRoutes.post('/system/domains/:kind/:id/challenge', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const domain = await new DomainService(c.env.DB).get(purpose, id)
  let method: ChallengeMethod = 'http'
  if (wantsJson(c)) {
    const body = await readJson(c, challengeBodySchema)
    if (body.method) method = body.method
  }
  const challenge = await issueDomainChallenge(c.env.DB, purpose, id, method)
  await auditDomain(c, 'challenge', domain, domain, { expiresAt: challenge.expiresAt, challengeId: challenge.challengeId })
  return c.json({ challenge }, 200, { 'Cache-Control': 'no-store' })
})

const challengeIdSchema = z.uuid()
const proofSchema = z.object({
  version: z.literal(1),
  hostname: z.string().min(1).max(253),
  challengeId: challengeIdSchema,
  expiresAt: z.iso.datetime(),
  instanceId: z.string().min(1).max(128),
  signature: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
}).strict()
const verifySchema = z.union([
  z.object({ proof: proofSchema }).strict(),
  z.object({ challengeId: challengeIdSchema, reason: z.literal('PROBE_FAILED') }).strict(),
])
const malformedProofSchema = z.object({
  proof: z.object({ challengeId: challengeIdSchema }),
})

adminDomainRoutes.post('/system/domains/:kind/:id/verify', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const before = await new DomainService(c.env.DB).get(purpose, id)
  const raw = await readJson(c, z.unknown()).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === 'INVALID_JSON') return null
    throw error
  })
  const parsed = verifySchema.safeParse(raw)
  const malformed = malformedProofSchema.safeParse(raw)
  const input = parsed.success ? parsed.data : { challengeId: malformed.data?.proof.challengeId }
  const adapter = platformDomainAdapter(platformEnv(c.env))
  const { domain, failure } = await verifyDomain(c.env, purpose, id, input, {
    confirmPlatform: async (hostname) => {
      if (!adapter.available) return false
      const names = await adapter.listHostnames()
      return names.includes(hostname.toLowerCase())
    },
  })
  await auditDomain(c, 'verify', before, domain)
  if (failure) throw apiError(422, 'VERIFY_FAILED', '域名验证失败', { reason: failure })
  return c.json({ domain })
})

adminDomainRoutes.post('/system/domains/:kind/:id/check', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const before = await new DomainService(c.env.DB).get(purpose, id)
  const domain = await new DomainService(c.env.DB).check(purpose, id, (hostname) => resolveAddresses(hostname))
  await auditDomain(c, 'check', before, domain, { lastCheckResult: domain.lastCheckResult })
  return c.json({ domain })
})

adminDomainRoutes.post('/system/domains/:kind/:id/removal-ticket', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const { sessionKey } = await readCryptoMaterial(c.env.DATA, c.env)
  const ticket = await new DomainService(c.env.DB).issueRemovalTicket(
    sessionKey,
    c.get('principal').id,
    purpose,
    id,
    await requestHost(c),
  )
  return c.json(ticket, 200, { 'Cache-Control': 'no-store' })
})

adminDomainRoutes.post('/system/domains/:kind/:id/retire', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const service = new DomainService(c.env.DB)
  const before = await service.get(purpose, id)
  const domain = await service.retire(purpose, id)
  await auditDomain(c, 'retire', before, domain)
  return c.json({ domain, warning: purpose === 'subscription' ? 'SUBSCRIPTION_CLIENTS_MAY_NEED_UPDATE' : null })
})

adminDomainRoutes.post('/system/domains/:kind/:id/primary', async (c) => {
  const purpose = kindFromParam(c)
  const id = domainIdFromParam(c)
  const service = new DomainService(c.env.DB)
  const [before, previousPrimary] = await Promise.all([service.get(purpose, id), service.getPrimary(purpose)])
  const domain = await service.setPrimary(purpose, id)
  await auditDomain(c, 'primary', before, domain, { previousPrimary })
  return c.json({ domain, refreshList: true })
})

adminDomainRoutes.put('/system/domain-restriction', async (c) => {
  const { enabled } = await readJson(c, restrictionSchema)
  const before = await getDomainRestrictionEnabled(c.env.DB)
  await putDomainRestrictionEnabled(c.env.DB, enabled)
  await logAudit(c.env.DB, c.get('principal').id, 'domain.restriction', 'domain_restriction', null, {
    before: { enabled: before }, after: { enabled },
  })
  return c.json({ enabled })
})

adminDomainRoutes.get('/system/subscription-platforms', async (c) => {
  const platforms = await listPlatformSettings(c.env.DB)
  return c.json({ platforms })
})

adminDomainRoutes.put('/system/subscription-platforms', async (c) => {
  const input = await readJson(c, platformSettingsSchema)
  const platforms = await updatePlatformSettings(c.env.DB, input.platforms)
  return c.json({ platforms })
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
