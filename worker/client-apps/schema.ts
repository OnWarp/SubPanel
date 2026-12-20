import { z } from 'zod'
import {
  CLIENT_APP_DESCRIPTION_MAX,
  CLIENT_APP_ICON_URL_MAX,
  CLIENT_APP_NAME_MAX,
  CLIENT_APP_URL_MAX,
  checkClientAppUrl,
  clientAppPlatforms,
  isClientAppIconUrl,
} from '../../shared/client-apps.js'

export const clientAppIdSchema = z.string().regex(/^cli_[1-9]\d*$/u)

export const clientAppPlatformSchema = z.enum(clientAppPlatforms)

const nameSchema = z.string().trim().min(1).max(CLIENT_APP_NAME_MAX)
const descriptionSchema = z.string().trim().max(CLIENT_APP_DESCRIPTION_MAX)
const sortOrderSchema = z.number().int().nonnegative().max(1_000_000)

const rejectedUrlMessages: Record<string, string> = {
  empty: '请填写安装链接',
  too_long: `安装链接不能超过 ${CLIENT_APP_URL_MAX} 个字符`,
  scheme: '仅支持 https 链接和 itms-services 安装清单',
  shape: '安装链接格式无效',
  insecure: 'http 链接不安全，请改用 https 或 itms-services',
}

export function clientAppUrlProblem(value: string): string | null {
  const check = checkClientAppUrl(value)
  return check.ok ? null : rejectedUrlMessages[check.reason]
}

/** Install URL: https, or an itms-services download-manifest with an https manifest. */
export const clientAppUrlSchema = z.string().trim().max(CLIENT_APP_URL_MAX).superRefine((value, ctx) => {
  const problem = clientAppUrlProblem(value)
  if (problem) ctx.addIssue({ code: 'custom', message: problem })
})

const optionalIconUrlSchema = z.string().trim().max(CLIENT_APP_ICON_URL_MAX).refine(
  value => value.length === 0 || isClientAppIconUrl(value),
  '图标仅支持 https 链接',
)

export const clientAppWriteSchema = z.strictObject({
  name: nameSchema,
  platform: clientAppPlatformSchema,
  url: clientAppUrlSchema,
  description: descriptionSchema.default(''),
  iconUrl: optionalIconUrlSchema.optional(),
  sortOrder: sortOrderSchema.optional(),
  enabled: z.boolean().default(true),
})

export const clientAppEnabledSchema = z.strictObject({ enabled: z.boolean() })

export const clientAppReorderSchema = z.strictObject({
  ids: z.array(clientAppIdSchema).min(1).max(200),
}).superRefine((value, ctx) => {
  if (new Set(value.ids).size !== value.ids.length) {
    ctx.addIssue({ code: 'custom', path: ['ids'], message: '排序列表包含重复项' })
  }
})

export const clientAppSchema = z.strictObject({
  id: clientAppIdSchema,
  name: nameSchema,
  platform: clientAppPlatformSchema,
  url: clientAppUrlSchema,
  description: z.string(),
  iconUrl: z.string().nullable(),
  sortOrder: z.number().int().nonnegative(),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export type ClientAppWrite = z.input<typeof clientAppWriteSchema>
export type ClientAppRecord = z.infer<typeof clientAppSchema>

/** A fully resolved row: optional text cleaned, sort order and enabled defaulted. */
export type ClientAppFields = {
  name: string
  platform: ClientAppRecord['platform']
  url: string
  description: string
  iconUrl: string | null
  sortOrder: number
  enabled: boolean
}

/** A blank description or icon means "not set" rather than an empty string. */
export function cleanOptionalText(value: string | undefined): string {
  return (value ?? '').trim()
}

export function cleanOptionalIcon(value: string | undefined): string | null {
  const trimmed = cleanOptionalText(value)
  return trimmed ? trimmed : null
}
