import { z } from 'zod'
import { apiError } from '../platform/api-error.js'
import { requestDigest } from '../plans/admin-runtime.js'

const ttlSeconds = 300
export const passwordActionIds = ['users_password', 'users_reset_password', 'shares_create'] as const
const materialKey = (id: string) => `password-material:${id}`

export const passwordMaterialSchema = z.strictObject({
  password: z.string().min(8).max(128),
  userId: z.string().min(1).max(512),
  actionId: z.enum(passwordActionIds),
}).superRefine((value, context) => {
  if (value.actionId !== 'shares_create' && value.password.length < 12) {
    context.addIssue({ code: 'custom', path: ['password'], message: '密码至少 12 位' })
  }
})

export async function stagePasswordMaterial(env: Env, payload: z.infer<typeof passwordMaterialSchema>) {
  const parsed = passwordMaterialSchema.parse(payload)
  const passwordRef = crypto.randomUUID()
  const encoded = JSON.stringify(parsed)
  await env.DATA.put(materialKey(passwordRef), encoded, { expirationTtl: ttlSeconds })
  return {
    passwordRef,
    passwordHash: await requestDigest(JSON.parse(encoded)),
    expiresAt: Date.now() + ttlSeconds * 1000,
  }
}

export async function takePasswordMaterial(env: Env, input: {
  passwordRef: string
  passwordHash: string
  userId: string
  actionId: typeof passwordActionIds[number]
}) {
  const raw = await env.DATA.get(materialKey(input.passwordRef))
  if (!raw) throw apiError(409, 'VERSION_CONFLICT', '密码引用已失效，请在面板重新录入')
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    parsedJson = undefined
  }
  const matches = await requestDigest(parsedJson) === input.passwordHash
  await env.DATA.delete(materialKey(input.passwordRef))
  if (!matches) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
  const parsed = passwordMaterialSchema.safeParse(parsedJson)
  if (!parsed.success || parsed.data.userId !== input.userId || parsed.data.actionId !== input.actionId) {
    throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
  }
  return parsed.data.password
}
