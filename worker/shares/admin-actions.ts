import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { logAudit } from '../admin/audit.js'
import { takePasswordMaterial } from '../accounts/password-material.js'
import { userIdSchema } from '../accounts/schema.js'
import { DomainService } from '../domains/domain-service.js'
import { subscriptionIdSchema } from '../delivery/schema.js'
import { apiError } from '../platform/api-error.js'
import {
  idempotencyStatement, isPendingClaim, planAudit, readIdempotent, requestDigest, requireGlobalScope, storeIdempotent,
} from '../plans/admin-runtime.js'
import { resolveAdminShareTarget, shareOwnerVisible, visibleAdminShare } from './admin-service.js'
import {
  shareIdSchema, shareSettingsSchema, shareStatusSchema, type ShareSettings,
} from './schema.js'
import { adminChangeStatus, createShare, listAdminShares, ShareError, updateSettings } from './service.js'
import { readShareSettings } from './repository.js'

const shareView = z.looseObject({ id: z.string(), tokenPrefix: z.string() })
const settingsResult = z.strictObject({ settings: z.looseObject({}) })
const shareResult = z.strictObject({ share: shareView })
const createdShare = z.strictObject({ share: shareView, linkBaseUrl: z.string().nullable() })

const shareScope = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('unified') }),
  z.strictObject({ type: z.literal('template'), templateId: z.string().min(1).max(128) }),
])

const shareCreateInput = z.strictObject({
  userId: userIdSchema.optional(),
  subscriptionId: subscriptionIdSchema.optional(),
  scope: shareScope.optional(),
  remark: z.string().trim().max(200).optional(),
  expiresAt: z.iso.datetime().optional(),
  allowOriginalLink: z.boolean().optional(),
  showSubscriptionName: z.boolean().optional(),
  showGroups: z.boolean().optional(),
  showExpiry: z.boolean().optional(),
  showNodeNames: z.boolean().optional(),
  requireLogin: z.boolean().optional(),
  maxAccessCount: z.number().int().positive().max(1_000_000).nullable().optional(),
  accessControl: z.enum(['none', 'password']).optional(),
  passwordRef: z.uuid().optional(),
  passwordHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  key: z.string().min(1).max(128).optional(),
}).superRefine((value, context) => {
  if (Boolean(value.subscriptionId) === Boolean(value.scope)) {
    context.addIssue({ code: 'custom', path: ['scope'], message: '请选择分享范围' })
  }
  if (Boolean(value.userId) !== Boolean(value.scope)) {
    context.addIssue({ code: 'custom', path: ['userId'], message: '请选择分享用户' })
  }
  if (value.accessControl === 'password' && !value.passwordRef) {
    context.addIssue({ code: 'custom', path: ['passwordRef'], message: 'Password is required' })
  }
  if (value.accessControl === 'none' && value.passwordRef) {
    context.addIssue({ code: 'custom', path: ['passwordRef'], message: 'Password is not allowed' })
  }
  if (Boolean(value.passwordRef) !== Boolean(value.passwordHash)) {
    context.addIssue({ code: 'custom', path: ['passwordHash'], message: '密码引用无效' })
  }
})

const strictShareSettings = z.strictObject({
  enabled: z.boolean(),
  createAllowed: z.boolean(),
  maxSharesPerSubscription: z.number().int().min(1).max(100),
  maxActiveSharesPerUser: z.number().int().min(1).max(1_000),
  maxValidityDays: z.number().int().min(1).max(3_650),
  defaultAllowOriginalLink: z.boolean(),
  defaultAccessControl: z.enum(['none', 'password']),
  requireLoginDefault: z.boolean(),
  publicBaseUrl: z.string().max(256),
}).superRefine((value, context) => {
  if (!shareSettingsSchema.safeParse(value).success) {
    context.addIssue({ code: 'custom', path: ['publicBaseUrl'], message: '公网基址必须是空字符串或 http(s) 源站' })
  }
})

function raiseShare(error: unknown): never {
  if (error instanceof ShareError) throw apiError(error.status, error.code, error.message)
  throw error
}

async function auditShare(context: ActionContext, action: string, id: string | null) {
  await logAudit(context.env.DB, context.principal.id, action, 'shares', id, planAudit(context))
}

export const sharesList = defineAdminAction({
  id: 'shares_list', title: '查看分享', description: '按用户、订阅或状态读取分享。结果不含令牌和访问密码',
  permission: 'shares.read', risk: 'read', retry: 'safe',
  input: z.strictObject({
    user: userIdSchema.optional(),
    subscription: subscriptionIdSchema.optional(),
    status: shareStatusSchema.optional(),
  }),
  output: z.strictObject({ shares: z.array(shareView) }),
  async handler(context, input) {
    try {
      const shares = await listAdminShares(context.env, input)
      return { shares: shares.filter(share => shareOwnerVisible(context.userScope, share.ownerUserId)) }
    } catch (error) {
      raiseShare(error)
    }
  },
})

export const sharesCreate = defineAdminAction({
  id: 'shares_create', title: '创建分享',
  description: '为指定用户或旧订阅创建分享。访问密码只接受面板短时引用。委托调用必须带幂等键，结果不含明文令牌',
  permission: 'shares.create', risk: 'write', retry: 'idempotency_key',
  input: shareCreateInput, output: createdShare,
  async handler(context, input) {
    const { key, passwordRef, ...params } = input
    if (context.grantId && !key) throw apiError(400, 'VALIDATION_FAILED', '需要幂等键')
    const digest = await requestDigest(params)
    if (context.grantId && key) {
      const existing = await readIdempotent(context.env.DB, context.grantId, 'shares_create', key, digest)
      if (existing && !isPendingClaim(existing)) return createdShare.parse(existing)
      if (isPendingClaim(existing)) throw apiError(409, 'IDEMPOTENCY_CONFLICT', '请求仍在处理')
      try {
        await idempotencyStatement(context.env.DB, context.grantId, 'shares_create', key, digest, { pending: true }).run()
      } catch (error) {
        const replay = await readIdempotent(context.env.DB, context.grantId, 'shares_create', key, digest)
        if (replay && !isPendingClaim(replay)) return createdShare.parse(replay)
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw apiError(409, 'IDEMPOTENCY_CONFLICT', '请求仍在处理')
        }
        throw error
      }
    }
    try {
      const created = await createSharedShare(context, input)
      if (context.grantId && key) await storeIdempotent(context.env.DB, context.grantId, 'shares_create', key, created)
      return created
    } catch (error) {
      if (context.grantId && key) {
        await context.env.DB.prepare(`DELETE FROM mcp_idempotency
          WHERE grant_id=? AND action_id='shares_create' AND request_key=? AND result=?`)
          .bind(context.grantId, key, JSON.stringify({ pending: true })).run()
      }
      raiseShare(error)
    }
  },
})

async function createSharedShare(context: ActionContext, input: z.infer<typeof shareCreateInput>) {
  const userKey = input.userId ?? `subscription:${input.subscriptionId ?? ''}`
  const password = input.passwordRef && input.passwordHash
    ? await takePasswordMaterial(context.env, {
      passwordRef: input.passwordRef, passwordHash: input.passwordHash, userId: userKey, actionId: 'shares_create',
    })
    : undefined
  const resolved = await resolveAdminShareTarget(context.env.DB, input)
  if (!shareOwnerVisible(context.userScope, resolved.ownerUserId)) {
    throw apiError(404, 'SUBSCRIPTION_NOT_FOUND', '订阅不存在')
  }
  const result = await createShare(context.env, resolved.ownerUserId, {
    scope: resolved.scope,
    remark: input.remark,
    expiresAt: input.expiresAt,
    allowOriginalLink: input.allowOriginalLink,
    showSubscriptionName: input.showSubscriptionName,
    showGroups: input.showGroups,
    showExpiry: input.showExpiry,
    showNodeNames: input.showNodeNames,
    requireLogin: input.requireLogin,
    maxAccessCount: input.maxAccessCount,
    accessControl: input.accessControl,
    password,
  }, undefined, context.principal.role, { actor: context.principal.id, detail: planAudit(context) })
  context.capture?.(result.token)
  const linkBaseUrl = await new DomainService(context.env.DB).getOrigin('subscription')
  return { share: result.share, linkBaseUrl }
}

async function changeShare(context: ActionContext, id: string, status: 'disabled' | 'revoked') {
  await visibleAdminShare(context.env, id, context.userScope)
  try {
    const share = await adminChangeStatus(context.env, id, status, undefined, context.principal.id, planAudit(context))
    return { share }
  } catch (error) {
    raiseShare(error)
  }
}

export const sharesDisable = defineAdminAction({
  id: 'shares_disable', title: '停用分享', description: '停用一条分享。范围外的分享按不存在处理',
  permission: 'shares.disable', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: shareIdSchema }), output: shareResult,
  handler: (context, { id }) => changeShare(context, id, 'disabled'),
})

export const sharesRevoke = defineAdminAction({
  id: 'shares_revoke', title: '撤销分享', description: '撤销一条分享。范围外的分享按不存在处理',
  permission: 'shares.revoke', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: shareIdSchema }), output: shareResult,
  handler: (context, { id }) => changeShare(context, id, 'revoked'),
})

export const shareSettingsList = defineAdminAction({
  id: 'share_settings_list', title: '查看分享设置', description: '读取分享开关、数量上限和公网基址',
  permission: 'shares.settings.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: settingsResult,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return { settings: await readShareSettings(context.env) }
  },
})

export const shareSettingsUpdate = defineAdminAction({
  id: 'share_settings_update', title: '保存分享设置', description: '更新分享开关、数量上限和公网基址',
  permission: 'shares.settings.write', risk: 'write', retry: 'safe',
  input: strictShareSettings, output: settingsResult,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    const parsed = shareSettingsSchema.parse(input) as ShareSettings
    try {
      const settings = await updateSettings(context.env, parsed)
      await auditShare(context, 'share_settings_update', null)
      return { settings }
    } catch (error) {
      raiseShare(error)
    }
  },
})
