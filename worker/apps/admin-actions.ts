import { z } from 'zod'
import { countContentAudience } from '../accounts/permissions.js'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { APPS_D1_READY_KEY, isModuleReady } from '../db/module-switch.js'
import { getShowAppDownloads } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { activePlanGuard, planAudit, requireGlobalScope, runIdempotent } from '../plans/admin-runtime.js'
import { planBatchAborted } from '../plans/service.js'
import { toAdminApp } from './admin-view.js'
import { appIdSchema, appWriteSchema, platformNameSchema, platformWriteSchema, type App, type AppsSnapshot, type Platform } from './schema.js'
import { AppsError, createApp, deleteApp, readAppsState, setAppEnabled, updateApp } from './service.js'

const appInput = z.strictObject({
  ...appWriteSchema.shape, platforms: z.array(z.strictObject(platformWriteSchema.shape)).min(1).max(5),
}).refine(input => new Set(input.platforms.map(platform => platform.platform)).size === input.platforms.length)

const appView = z.strictObject({
  id: appIdSchema, name: z.string(), description: z.string(), enabled: z.boolean(), sortOrder: z.number(),
  createdAt: z.string(), updatedAt: z.string(),
  platforms: z.array(z.strictObject({
    id: z.string(), platform: platformNameSchema, sortOrder: z.number(), createdAt: z.string(), updatedAt: z.string(),
    downloadUrl: z.string().optional(), documentationUrl: z.string().nullable().optional(),
    downloadPath: z.string().optional(),
  })),
})
const appResult = z.strictObject({ app: appView })

function view(context: ActionContext, app: App, platforms: Platform[]) {
  const resolved = toAdminApp(app, platforms)
  if (!context.grantId) return resolved
  return { ...resolved, platforms: resolved.platforms.map(({ downloadUrl: _, documentationUrl: _docs, ...item }) => ({
    ...item, downloadPath: '/api/apps/' + app.id + '?download=' + item.id,
  })) }
}

async function run<T>(context: ActionContext, write: boolean, operation: () => Promise<T>) {
  requireGlobalScope(context.userScope)
  if (write && context.grantId && !await isModuleReady(context.env.DB, APPS_D1_READY_KEY)) {
    throw apiError(409, 'APPS_NOT_READY', '应用目录尚未迁移至 D1')
  }
  try {
    return await operation()
  } catch (error) {
    if (planBatchAborted(error)) throw apiError(409, 'VERSION_CONFLICT', '应用目录或委托已变化，请重新读取')
    if (error instanceof AppsError) {
      if (error.code === 'APP_NOT_FOUND') throw apiError(404, error.code, '应用不存在')
      if (error.code === 'APPS_SNAPSHOT_TOO_LARGE') throw apiError(413, error.code, '应用数据超过大小限制')
      throw apiError(500, 'APPS_STATE_INVALID', '应用数据不可用')
    }
    throw error
  }
}

function audit(context: ActionContext, action: string, id: string | null) {
  return [
    ...activePlanGuard(context),
    auditStatement(context.env.DB, context.principal.id, action, 'apps', id, planAudit(context)),
  ]
}

export const appsList = defineAdminAction({
  id: 'apps_list', title: '查看应用目录', description: '读取应用及平台。下载地址由受控入口按当前权限解析。',
  permission: 'content.apps.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}),
  output: z.strictObject({ schemaVersion: z.number(), revision: z.number(), updatedAt: z.string().nullable(), apps: z.array(appView) }),
  handler: context => run(context, false, async () => {
    const { schemaVersion, revision, updatedAt, apps, platforms } = await readAppsState(context.env)
    return { schemaVersion, revision, updatedAt, apps: apps.map(app => view(context, app, platforms)) }
  }),
})

export const appsCreate = defineAdminAction({
  id: 'apps_create', title: '创建应用草稿', description: '创建应用草稿。使用可见性操作预览和发布。',
  permission: 'content.apps.write', risk: 'write', retry: 'idempotency_key',
  input: appInput.extend({ key: z.string().min(1).max(128) }), output: appResult,
  handler: (context, { key, ...input }) => run(context, true, async () => {
    if (context.grantId && input.enabled) throw apiError(400, 'VALIDATION_FAILED', '请先创建应用草稿')
    return runIdempotent(context, 'apps_create', key, input, appResult, async insert => {
      const { app, platforms } = await createApp(context.env, input, undefined, (next: AppsSnapshot) => {
        const created = next.apps[next.apps.length - 1]
        return [...audit(context, 'apps_create', created.id), ...insert({ app: view(context, created, next.platforms) })]
      })
      return { app: view(context, app, platforms) }
    })
  }),
})

export const appsUpdate = defineAdminAction({
  id: 'apps_update', title: '更新应用草稿', description: '更新应用和平台。发布或撤回使用独立的可见性操作。',
  permission: 'content.apps.write', risk: 'write', retry: 'safe',
  input: appInput.extend({ id: appIdSchema }), output: appResult,
  handler: (context, { id, ...input }) => run(context, true, async () => {
    const { app, platforms } = await updateApp(context.env, id, input, undefined, () => audit(context, 'apps_update', id), Boolean(context.grantId))
    return { app: view(context, app, platforms) }
  }),
})

export const appsEnabled = defineAdminAction({
  id: 'apps_enabled', title: '发布或撤回应用', description: '先预览有下载权限的受众人数，再用目录版本提交可见性变更。',
  permission: 'content.apps.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: appIdSchema, enabled: z.boolean(), previewOnly: z.boolean().optional(), expectedRevision: z.number().int().nonnegative().optional() }),
  output: z.strictObject({ app: appView.optional(), preview: z.strictObject({ revision: z.number(), before: z.number(), after: z.number() }).optional() }),
  handler: (context, { id, enabled, previewOnly, expectedRevision }) => run(context, !previewOnly, async () => {
    const snapshot = await readAppsState(context.env)
    const current = snapshot.apps.find(app => app.id === id)
    if (!current) throw new AppsError('APP_NOT_FOUND')
    if (previewOnly) {
      const audience = await countContentAudience(context.env.DB, 'app.download')
      const total = await getShowAppDownloads(context.env.DB) ? audience : 0
      return { preview: { revision: snapshot.revision, before: current.enabled ? total : 0, after: enabled ? total : 0 } }
    }
    if (context.grantId && expectedRevision === undefined) throw apiError(400, 'VALIDATION_FAILED', '请先预览，再提交目录版本')
    const app = await setAppEnabled(context.env, id, enabled, undefined, () => audit(context, 'apps_enabled', id),
      context.grantId ? expectedRevision : undefined)
    return { app: view(context, app, snapshot.platforms) }
  }),
})

export const appsDelete = defineAdminAction({
  id: 'apps_delete', title: '删除应用草稿', description: '删除应用及其平台配置。已发布应用须先撤回。',
  permission: 'content.apps.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: appIdSchema }), output: z.strictObject({ ok: z.boolean() }),
  handler: (context, { id }) => run(context, true, async () => {
    await deleteApp(context.env, id, undefined, () => audit(context, 'apps_delete', id), Boolean(context.grantId))
    return { ok: true }
  }),
})
