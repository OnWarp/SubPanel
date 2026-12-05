import { z } from 'zod'
import { defineAdminAction } from '../admin/actions/registry.js'
import { registerTestDelivery, testDeliveryOutput } from '../notifications/test-delivery.js'
import { requireGlobalScope } from '../plans/admin-runtime.js'
import { sendTestEmail } from './email.js'
import { emailInputSchema } from './schema.js'

export const mailTestCreate = defineAdminAction({
  id: 'mail_test_create', title: '发送测试邮件',
  description: '向指定地址发送一封测试邮件，使用相同 key 查询原投递结果',
  permission: 'mail.test.send', risk: 'write', retry: 'idempotency_key',
  input: z.strictObject({ email: emailInputSchema, key: z.string().min(1).max(128) }), output: testDeliveryOutput,
  async handler(context, { email, key }) {
    requireGlobalScope(context.userScope)
    return registerTestDelivery(context, 'mail_test_create', key, { email }, async deliveryId => {
      const result = await sendTestEmail(email, deliveryId)
      context.capture?.(result)
      return { ok: result.ok, provider: result.provider, status: result.ok ? 'sent' : result.provider ? 'needs_review' : 'failed' }
    })
  },
})
