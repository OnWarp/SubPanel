import type { Context } from 'hono'
import type { AppEnv } from '../app-env.js'
import { clientFromUserAgent } from '../delivery/public-client.js'
import { ApiError } from '../platform/api-error.js'
import { recordActivity, requestActivity, type ActivityEvent } from './events.js'

type SubscriptionEvent = Extract<ActivityEvent, { type: 'subscription.fetch' }>

function clientMetadata(agent: string) {
  const detected = clientFromUserAgent(agent)
  const product = /\b(?:mihomo|clash(?:\.meta)?|stash|sing-?box|karing|surge|loon|quantumultx?|v2ray[ng]|nekobox|shadowrocket)[ /]v?(\d{1,6}(?:\.\d{1,6}){0,4})\b/iu.exec(agent)
  const system = [
    [/Android/iu, 'Android'], [/iPhone|iPad|\biOS\b/iu, 'iOS'], [/Windows/iu, 'Windows'],
    [/Mac OS|macOS|darwin/iu, 'macOS'], [/Linux/iu, 'Linux'],
  ] as const
  return {
    clientName: detected === 'generic' ? 'unknown' : detected,
    clientVersion: product?.[1],
    system: system.find(([pattern]) => pattern.test(agent))?.[1] ?? 'unknown',
  }
}

export async function trackSubscription(c: Context<AppEnv>, userId: string, instanceId: string | null,
  memberId: string | undefined, deliver: (event: SubscriptionEvent) => Promise<Response>) {
  if (c.req.method !== 'GET') return deliver(newSubscriptionEvent(userId, instanceId, memberId, c))
  const context = requestActivity(c)
  const event = newSubscriptionEvent(userId, instanceId, memberId, c)
  try {
    const response = await deliver(event)
    event.httpStatus = response.status
    return response
  } catch (error) {
    event.httpStatus = error instanceof ApiError ? error.status : 500
    event.outcome = event.httpStatus < 500 ? 'denied' : 'failed'
    event.details.reason ??= event.httpStatus === 429 ? 'rate_limited'
      : error instanceof ApiError && error.code === 'SUBSCRIPTION_CLIENT_NOT_FOUND' ? 'invalid_format'
        : event.httpStatus < 500 ? 'unavailable' : 'render_failed'
    throw error
  } finally {
    recordActivity(c, event, context)
  }
}

function newSubscriptionEvent(userId: string, instanceId: string | null, memberId: string | undefined,
  c: Context<AppEnv>): SubscriptionEvent {
  const cf = c.req.raw.cf
  const client = clientMetadata((c.req.header('User-Agent') ?? '').slice(0, 512))
  const location = (value: unknown) => typeof value === 'string' ? value.slice(0, 128) : undefined
  return {
    type: 'subscription.fetch',
    subjectUserId: userId,
    actorType: 'anonymous',
    resourceType: 'subscription',
    resourceId: instanceId ?? undefined,
    httpStatus: 500,
    outcome: 'failed',
    clientName: client.clientName,
    countryCode: typeof cf?.country === 'string' && /^[A-Z]{2}$/u.test(cf.country) ? cf.country : undefined,
    details: {
      subscriptionType: memberId ? 'member' : instanceId === null ? 'aggregate' : 'package',
      memberId,
      clientVersion: client.clientVersion,
      system: client.system,
      region: location(cf?.region),
      city: location(cf?.city),
      network: location(cf?.asOrganization),
      asn: typeof cf?.asn === 'number' ? cf.asn : undefined,
      sourceTrust: cf ? 'cloudflare' : 'unknown',
      artifactSource: 'unknown',
    },
  }
}
