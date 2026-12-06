import { z } from 'zod'
import { mailReferenceKeys, resolveMailSecretReference, resendKeyReference, smtpUrlReference } from '../accounts/mail-secret-ref.js'
import { upsertSettingStatement } from '../db/module-switch.js'
import { apiError } from '../platform/api-error.js'
import { mailProviderSchema, mailSettingsPatchSchema, readPublicMailSettings, updateMailSettings } from './mail-settings.js'
import { diffUserSettingsDocuments, readUserSettingsDocument, rollbackUserSettings, userSettingsInput, userSettingsRollbackInput, writeUserSettings } from './user-settings.js'
import { listSnapshots, parseSnapshotDocument, readSnapshot } from './user-settings-snapshot-store.js'
import { readAdminUserNavigation, userNavigationInput, writeAdminUserNavigation } from './user-navigation.js'
import { homeShortcutsInput, readAdminHomeShortcuts, writeAdminHomeShortcuts } from './home-shortcuts.js'
import { defineAdminAction } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { getShowAppDownloads, putShowAppDownloads } from '../db/settings-repository.js'
import { activePlanGuard, planAudit, requireGlobalScope } from '../plans/admin-runtime.js'

const appDownloads = z.strictObject({ enabled: z.boolean() })

export const appDownloadsList = defineAdminAction({
  id: 'system_app_downloads_list', title: '查看应用下载入口',
  description: '读取应用下载模块是否在站点显示',
  permission: 'content.app_downloads.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: appDownloads,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return { enabled: await getShowAppDownloads(context.env.DB) }
  },
})

export const appDownloadsUpdate = defineAdminAction({
  id: 'system_app_downloads_update', title: '设置应用下载入口',
  description: '设置应用下载模块是否对拥有下载权限的用户可见',
  permission: 'content.app_downloads.write', risk: 'write', retry: 'safe',
  input: appDownloads, output: appDownloads,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    await putShowAppDownloads(db, input.enabled, new Date().toISOString(), [
      ...activePlanGuard(context),
      auditStatement(db, context.principal.id, 'put.system.app-downloads', 'system', null,
        { enabled: input.enabled, ...planAudit(context) }),
    ])
    return input
  },
})

const navigationResult = z.strictObject({
  schemaVersion: z.number(), revision: z.number(), items: z.unknown(), defaultItems: z.array(z.unknown()),
  modules: z.strictObject({
    knowledge: z.boolean(), downloads: z.boolean().nullable(),
    nodes: z.boolean(), subscriptions: z.boolean(),
  }),
})

export const userNavigationList = defineAdminAction({
  id: 'system_user_navigation_list', title: '查看用户导航', description: '读取移动端导航、默认入口、模块可见性和版本',
  permission: 'content.user_navigation.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: navigationResult,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return readAdminUserNavigation(context.env.DB)
  },
})

export const userNavigationUpdate = defineAdminAction({
  id: 'system_user_navigation_update', title: '更新用户导航', description: '按当前版本更新移动端导航。个人权限仍控制各入口是否可见',
  permission: 'content.user_navigation.write', risk: 'write', retry: 'safe',
  input: userNavigationInput, output: navigationResult,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return writeAdminUserNavigation(context, input)
  },
})

export const homeShortcutsList = defineAdminAction({
  id: 'system_home_shortcuts_list', title: '查看首页快捷入口', description: '读取首页快捷入口、模块可见性和版本',
  permission: 'content.home_shortcuts.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: navigationResult,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return readAdminHomeShortcuts(context.env.DB)
  },
})

export const homeShortcutsUpdate = defineAdminAction({
  id: 'system_home_shortcuts_update', title: '更新首页快捷入口', description: '按当前版本更新首页快捷入口。个人权限仍控制各入口是否可见',
  permission: 'content.home_shortcuts.write', risk: 'write', retry: 'safe',
  input: homeShortcutsInput, output: navigationResult,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return writeAdminHomeShortcuts(context, input)
  },
})

export const mailSettingsList = defineAdminAction({
  id: 'system_mail_list', title: '查看邮件渠道设置',
  description: '读取邮件渠道设置与凭据配置状态，输出不包含密码或 API 密钥',
  permission: 'mail.settings.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}),
  output: z.strictObject({
    settings: z.strictObject({
      provider: mailProviderSchema, from: z.string(), smtpHost: z.string(), smtpPort: z.number().nullable(),
      smtpUser: z.string(), smtpPasswordSet: z.boolean(), resendApiKeySet: z.boolean(),
    }),
  }),
  async handler(context) {
    requireGlobalScope(context.userScope)
    const settings = await readPublicMailSettings(context.env.DB)
    return { settings: context.grantId ? { ...settings, smtpUser: settings.smtpUser ? '••••••••' : '' } : settings }
  },
})

export const mailSettingsUpdate = defineAdminAction({
  id: 'system_mail_update', title: '更新邮件渠道',
  description: '切换邮件供应商和发件人，引用已部署的邮件专用 Worker Secret',
  permission: 'mail.settings.write', risk: 'write', retry: 'safe',
  input: z.strictObject({
    provider: mailProviderSchema.optional(), from: z.string().trim().max(320).optional(),
    smtpUrlRef: smtpUrlReference.optional(), resendApiKeyRef: resendKeyReference.optional(),
  }),
  output: z.strictObject({ ok: z.boolean() }),
  async handler(context, { smtpUrlRef, resendApiKeyRef, ...patch }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    const now = new Date().toISOString()
    const transaction = [...activePlanGuard(context)]
    for (const [provider, reference] of [['smtp', smtpUrlRef], ['resend', resendApiKeyRef]] as const) {
      if (!reference) continue
      if (!resolveMailSecretReference(context.env, provider, reference)) {
        throw apiError(400, 'VALIDATION_FAILED', '未找到指定邮件密钥引用')
      }
      transaction.push(upsertSettingStatement(db, mailReferenceKeys[provider], reference, now))
    }
    transaction.push(auditStatement(db, context.principal.id, 'system_mail_update', 'system', null, planAudit(context)))
    const settingsPatch = !context.grantId && context.webInput !== undefined
      ? mailSettingsPatchSchema.parse(context.webInput) : patch
    await updateMailSettings(db, settingsPatch, now, transaction)
    if (!context.grantId) context.capture?.({ settings: await readPublicMailSettings(db) })
    return { ok: true }
  },
})

const userSettingsDocument = z.looseObject({
  schemaVersion: z.literal(1),
  revision: z.number(),
  fields: z.record(z.string(), z.looseObject({
    value: z.unknown(),
    source: z.enum(['default', 'stored', 'invalid']),
  })),
})

export const userSettingsList = defineAdminAction({
  id: 'system_user_settings_list', title: '查看用户端设置',
  description: '读取用户端设置、当前版本和各字段来源。输出不含邮件密码或 API 密钥',
  permission: 'system.user_settings.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: userSettingsDocument,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return readUserSettingsDocument(context.env.DB)
  },
})

export const userSettingsUpdate = defineAdminAction({
  id: 'system_user_settings_update', title: '更新用户端设置',
  description: '按当前版本更新用户端设置。版本已被他人更新时返回冲突和当前文档',
  permission: 'system.user_settings.write', risk: 'write', retry: 'safe',
  input: userSettingsInput, output: userSettingsDocument,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return writeUserSettings(context.env.DB, context.principal.id, input, planAudit(context))
  },
})

const snapshotRowSchema = z.strictObject({
  id: z.number().int().positive(),
  revision: z.number().int().nonnegative(),
  source: z.enum(['user-settings', 'user-navigation', 'home-shortcuts']),
  document_json: z.string(),
  created_at: z.string(),
  created_by: z.string(),
})

export const userSettingsSnapshotsList = defineAdminAction({
  id: 'system_user_settings_snapshots_list', title: '查看用户端设置快照',
  description: '读取验证期保留的配置快照列表（方案§5 回滚快照），最新在前',
  permission: 'system.user_settings.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: z.strictObject({ snapshots: z.array(snapshotRowSchema) }),
  async handler(context) {
    requireGlobalScope(context.userScope)
    const snapshots = await listSnapshots(context.env.DB)
    return { snapshots }
  },
})

export const userSettingsSnapshotDetail = defineAdminAction({
  id: 'system_user_settings_snapshot_detail', title: '对比用户端设置快照',
  description: '读取某个版本快照并与当前文档逐字段对比（方案§5 迁移后对比同一用户升级前后的呈现）',
  permission: 'system.user_settings.read', risk: 'read', retry: 'safe',
  input: z.strictObject({ id: z.number().int().positive() }),
  output: z.strictObject({
    snapshot: snapshotRowSchema.extend({ document: userSettingsDocument }),
    current: userSettingsDocument,
    diff: z.array(z.strictObject({
      key: z.string(), label: z.string(), section: z.string(),
      snapshotValue: z.unknown(), currentValue: z.unknown(),
    })),
  }),
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    const db = context.env.DB
    const row = await readSnapshot(db, input.id)
    const document = row ? parseSnapshotDocument(row) : null
    if (!row || !document) throw apiError(404, 'SNAPSHOT_NOT_FOUND', '未找到该版本快照')
    const current = await readUserSettingsDocument(db)
    return { snapshot: { ...row, document }, current, diff: diffUserSettingsDocuments(document, current) }
  },
})

export const userSettingsRollback = defineAdminAction({
  id: 'system_user_settings_rollback', title: '按版本回滚用户端设置',
  description: '把某个快照版本的配置作为新版本恢复（方案§5）。版本号只向前推进并记录审计，不会覆盖上线后的管理员修改',
  permission: 'system.user_settings.write', risk: 'write', retry: 'safe',
  input: userSettingsRollbackInput, output: userSettingsDocument,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return rollbackUserSettings(context.env.DB, context.principal.id, input, planAudit(context))
  },
})
