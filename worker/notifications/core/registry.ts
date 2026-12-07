import { z } from 'zod'

// Unified notification center (P1 core). The registries below are the single
// source of truth for events and channel providers: registering a definition
// makes it appear in the policy matrix, the template lists and the user
// preference pages without touching any business module.

export type NotificationAudience = 'user' | 'admin' | 'all'
export type NotificationKind = 'business' | 'transactional'
// Priority model (Roye 2026-12-07 23:44): the administrator only sets a
// per-(event, channel) priority; whether an `optional` combination delivers
// is the user's own choice in their notification preferences (default off).
// The P1/P2 four-mode matrix (disabled/opt_in/opt_out/required) was replaced
// by these three priorities.
export type PolicyPriority = 'required' | 'optional' | 'disabled'
export const policyPriorities: readonly PolicyPriority[] = ['required', 'optional', 'disabled']

export type DeliveryStatus =
  | 'queued' | 'processing' | 'sent' | 'retry_wait' | 'failed' | 'skipped' | 'cancelled'

export interface NotificationEventDefinition {
  /** Stable event id (`<domain>.<object>.<action>`); never rename an id, only the title. */
  id: string
  category: string
  title: string
  audience: NotificationAudience
  /**
   * `business` events join the policy matrix and user preferences.
   * `transactional` events (verification codes, password reset) use the same
   * template and delivery engine but carry an independent policy: they are
   * always delivered when the channel is available and never consult user
   * notification preferences.
   */
  kind: NotificationKind
  /** Runtime schema every emitted payload is validated against. */
  payloadSchema: z.ZodType
  /** Variables templates may reference (`{{name}}`). */
  variables: readonly string[]
  /** Template id of the main template (channel `*`). */
  defaultTemplate: string
  supportedChannels: readonly string[]
}

export interface ChannelCapabilities {
  inbox?: boolean
  subject?: boolean
  text?: boolean
  html?: boolean
  test?: boolean
  /** Provider honours Retry-After style hints (e.g. Telegram 429). */
  retryAfter?: boolean
}

export interface SendInput {
  deliveryId: string
  recipient: { userId: string; address: string | null }
  template: ResolvedTemplate
  payload: Record<string, unknown>
  locale: string
}

export interface SendResult {
  ok: boolean
  /** Permanent failures are never retried automatically. */
  permanent?: boolean
  /** Provider-advertised delay (Retry-After); wins over the backoff schedule. */
  retryAfterMs?: number
  error?: string
}

export interface ResolvedTemplate {
  templateId: string
  version: number
  subject: string | null
  body: string
}

export interface NotificationChannelProvider {
  id: string
  title: string
  capabilities: ChannelCapabilities
  /** Returns a list of configuration problems; empty means usable. */
  validateConfig(env: Env, config: unknown): Promise<string[]>
  /** Resolve the delivery address for a recipient; null = no valid address. */
  resolveRecipient(env: Env, userId: string, config: unknown): Promise<string | null>
  /** Render the pinned template version into channel-native content. */
  render(template: ResolvedTemplate, payload: Record<string, unknown>, locale: string): unknown
  send(env: Env, config: unknown, input: SendInput): Promise<SendResult>
  test(env: Env, config: unknown, address: string): Promise<boolean>
}

const eventRegistry = new Map<string, NotificationEventDefinition>()
const providerRegistry = new Map<string, NotificationChannelProvider>()

const eventIdPattern = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,3}$/u

export function registerNotificationEvent(definition: NotificationEventDefinition): NotificationEventDefinition {
  if (!eventIdPattern.test(definition.id)) {
    throw new Error(`Invalid notification event id: ${definition.id}`)
  }
  if (eventRegistry.has(definition.id)) throw new Error(`Duplicate notification event: ${definition.id}`)
  if (!definition.title.trim() || !definition.variables.length || !definition.supportedChannels.length) {
    throw new Error(`Invalid notification event definition: ${definition.id}`)
  }
  eventRegistry.set(definition.id, Object.freeze({ ...definition }))
  return definition
}

export function getNotificationEvent(id: string): NotificationEventDefinition | null {
  return eventRegistry.get(id) ?? null
}

export function listNotificationEvents(): NotificationEventDefinition[] {
  return [...eventRegistry.values()]
}

export function registerChannelProvider(provider: NotificationChannelProvider): NotificationChannelProvider {
  if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(provider.id)) {
    throw new Error(`Invalid channel provider id: ${provider.id}`)
  }
  if (providerRegistry.has(provider.id)) throw new Error(`Duplicate channel provider: ${provider.id}`)
  if (!provider.title.trim()) throw new Error(`Invalid channel provider: ${provider.id}`)
  providerRegistry.set(provider.id, Object.freeze({ ...provider }))
  return provider
}

export function getChannelProvider(id: string): NotificationChannelProvider | null {
  return providerRegistry.get(id) ?? null
}

export function listChannelProviders(): NotificationChannelProvider[] {
  return [...providerRegistry.values()]
}
