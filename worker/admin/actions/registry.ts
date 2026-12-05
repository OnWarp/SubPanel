import { z } from 'zod'
import type { ActivityRecorder } from '../../activity/events.js'
import type { Principal } from '../../app-env.js'
import { apiError } from '../../platform/api-error.js'

const risks = ['read', 'write', 'high'] as const
const retryPolicies = ['safe', 'idempotency_key', 'approval'] as const

export type ActionContext = {
  env: Env
  principal: Principal
  requestId: string
  grantId: string
  grantRevision: number
  recordActivity?: ActivityRecorder
  userScope: 'all' | readonly string[]
  requestHost?: () => Promise<string>
  uploadBody?: ReadableStream<Uint8Array> | null
  // Web-only sink for values that must stay out of the tool result.
  capture?: (value: unknown) => void
  webInput?: unknown
}

type ActionDefinition<I extends z.ZodType, O extends z.ZodType> = {
  id: string
  title: string
  description: string
  permission: string
  risk: typeof risks[number]
  retry: typeof retryPolicies[number]
  input: I
  output: O
  handler: (context: ActionContext, input: z.output<I>) => Promise<z.input<O>>
}

type ActionMetadata = Omit<ActionDefinition<z.ZodType, z.ZodType>, 'handler'>

export function defineAdminAction<I extends z.ZodType, O extends z.ZodType>(definition: ActionDefinition<I, O>) {
  const { id, title, description, permission, risk, retry, input, output, handler } = definition
  if (!/^[a-z][a-z0-9_]*$/.test(id) || !title.trim() || !description.trim()
    || !permission?.trim() || !risks.includes(risk) || !retryPolicies.includes(retry)
    || !(input instanceof z.ZodType) || !(output instanceof z.ZodType) || typeof handler !== 'function') {
    throw new Error(`Invalid administrator action: ${id}`)
  }
  const inputSchema = z.toJSONSchema(input, { io: 'input' })
  const outputSchema = z.toJSONSchema(output)
  if (inputSchema.type !== 'object' || outputSchema.type !== 'object') {
    throw new Error(`Administrator action requires object schemas: ${id}`)
  }
  if (risk !== 'read' && inputSchema.additionalProperties !== false) {
    throw new Error(`Administrator action requires strict write input: ${id}`)
  }
  return {
    id, title, description, permission, risk, retry, inputSchema, outputSchema,
    async execute(raw: unknown, policy: ActionExecutionPolicy) {
      const context = await policy.loadIdentity()
      if (!context || context.principal.role !== 'admin' || !await policy.allows(context, definition)) {
        throw apiError(403, 'FORBIDDEN', '操作未获授权')
      }
      const parsed = input.safeParse(raw)
      if (!parsed.success) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
      await policy.checkVersion(context, definition, parsed.data)
      const result = output.parse(await handler(context, parsed.data))
      await policy.audit(context, definition)
      return result as Record<string, unknown>
    },
  }
}

export type ActionExecutionPolicy = {
  loadIdentity: () => Promise<ActionContext | null>
  allows: (context: ActionContext, action: ActionMetadata) => Promise<boolean>
  checkVersion: (context: ActionContext, action: ActionMetadata, input: unknown) => Promise<void>
  audit: (context: ActionContext, action: ActionMetadata) => Promise<void>
}

export type AdminAction = ReturnType<typeof defineAdminAction>

export function buildAdminActionRegistry(actions: readonly AdminAction[]): ReadonlyMap<string, AdminAction> {
  const registry = new Map<string, AdminAction>()
  for (const action of actions) {
    if (registry.has(action.id)) throw new Error(`Duplicate administrator action: ${action.id}`)
    registry.set(action.id, action)
  }
  return registry
}
