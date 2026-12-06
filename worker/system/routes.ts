import { appDownloadsList, appDownloadsUpdate, homeShortcutsList, homeShortcutsUpdate, userNavigationList, userNavigationUpdate, mailSettingsList, mailSettingsUpdate, userSettingsList, userSettingsUpdate, userSettingsSnapshotsList, userSettingsSnapshotDetail, userSettingsRollback } from './admin-actions.js'
import { registrationList, registrationUpdate } from '../accounts/registration-actions.js'
import { executeWebAction } from '../admin/actions/web.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import {
  registrationModeSchema,
} from '../db/settings-repository.js'
import { readJson } from '../platform/http.js'
import {
  mailSettingsPatchSchema,
} from './mail-settings.js'
import { readSystemStatus } from './status.js'

import { userNavigationWebInput } from './user-navigation.js'
import { homeShortcutsInput } from './home-shortcuts.js'
import { userSettingsInput, userSettingsRollbackInput } from './user-settings.js'
import { passwordActionIds, stagePasswordMaterial } from '../accounts/password-material.js'

export const adminSystemRoutes = new Hono<AppEnv>()

adminSystemRoutes.get('/system/user-navigation', async c =>
  c.json(await executeWebAction(c, userNavigationList, {})))
adminSystemRoutes.put('/system/user-navigation', async c =>
  c.json(await executeWebAction(c, userNavigationUpdate, await readJson(c, userNavigationWebInput, 400))))

adminSystemRoutes.get('/system/home-shortcuts', async c =>
  c.json(await executeWebAction(c, homeShortcutsList, {}), 200, { 'Cache-Control': 'private, no-store' }))
adminSystemRoutes.put('/system/home-shortcuts', async c => {
  c.header('Cache-Control', 'private, no-store')
  return c.json(await executeWebAction(c, homeShortcutsUpdate, await readJson(c, homeShortcutsInput, 400)))
})

adminSystemRoutes.get('/system/user-settings', async c =>
  c.json(await executeWebAction(c, userSettingsList, {})))
adminSystemRoutes.put('/system/user-settings', async c =>
  c.json(await executeWebAction(c, userSettingsUpdate, await readJson(c, userSettingsInput, 400))))

// Stage 5 (plan §5): verification-period snapshots and version rollback.
adminSystemRoutes.get('/system/user-settings/snapshots', async c =>
  c.json(await executeWebAction(c, userSettingsSnapshotsList, {}), 200, { 'Cache-Control': 'private, no-store' }))
adminSystemRoutes.get('/system/user-settings/snapshots/:id', async c => {
  const id = Number(c.req.param('id'))
  c.header('Cache-Control', 'private, no-store')
  return c.json(await executeWebAction(c, userSettingsSnapshotDetail, { id }))
})
adminSystemRoutes.post('/system/user-settings/rollback', async c =>
  c.json(await executeWebAction(c, userSettingsRollback, await readJson(c, userSettingsRollbackInput, 400))))

const passwordMaterialBody = z.strictObject({
  userId: z.string().min(1).max(512),
  actionId: z.enum(passwordActionIds),
  newPassword: z.string().min(8).max(128),
}).superRefine((value, context) => {
  if (value.actionId !== 'shares_create' && value.newPassword.length < 12) {
    context.addIssue({ code: 'custom', path: ['newPassword'], message: '密码至少 12 位' })
  }
})

adminSystemRoutes.post('/system/password-materials', async c => {
  const input = await readJson(c, passwordMaterialBody, 400, { includeValidationDetails: false })
  const staged = await stagePasswordMaterial(c.env, {
    password: input.newPassword, userId: input.userId, actionId: input.actionId,
  })
  return c.json({
    passwordRef: staged.passwordRef,
    passwordHash: staged.passwordHash,
    expiresAt: staged.expiresAt,
    userId: input.userId,
    actionId: input.actionId,
  })
})

const registrationBodySchema = z.object({ mode: registrationModeSchema }).strict()

adminSystemRoutes.get('/system/registration', async c =>
  c.json(await executeWebAction(c, registrationList, {})))

adminSystemRoutes.put('/system/registration', async c =>
  c.json(await executeWebAction(c, registrationUpdate, await readJson(c, registrationBodySchema))))

const appDownloadsBodySchema = z.object({ enabled: z.boolean() }).strict()

adminSystemRoutes.get('/system/app-downloads', async c =>
  c.json(await executeWebAction(c, appDownloadsList, {})))

adminSystemRoutes.put('/system/app-downloads', async c =>
  c.json(await executeWebAction(c, appDownloadsUpdate, await readJson(c, appDownloadsBodySchema))))

adminSystemRoutes.get('/system/mail', async c =>
  c.json(await executeWebAction(c, mailSettingsList, {})))

adminSystemRoutes.put('/system/mail', async (c) => {
  const patch = await readJson(c, mailSettingsPatchSchema)
  let body: unknown
  await executeWebAction(c, mailSettingsUpdate, {}, undefined, value => { body = value }, undefined, patch)
  return c.json(body)
})

adminSystemRoutes.get('/system/status', async (c) => {
  const status = await readSystemStatus(c.env.DB)
  return c.json({ status })
})
