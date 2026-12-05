import { requestHost } from '../../domains/host-gate.js'
import type { Context } from 'hono'
import { activityRecorder } from '../../activity/events.js'
import type { AppEnv } from '../../app-env.js'
import { logAudit } from '../audit.js'
import type { ActionExecutionPolicy, AdminAction } from './registry.js'

export function executeWebAction(
  c: Context<AppEnv>,
  action: AdminAction,
  input: unknown,
  checkVersion: ActionExecutionPolicy['checkVersion'] = async () => {},
  capture?: (value: unknown) => void,
  uploadBody?: ReadableStream<Uint8Array> | null,
  webInput?: unknown,
) {
  return action.execute(input, {
    loadIdentity: async () => {
      const principal = c.get('principal')
      return principal ? {
        env: c.env,
        principal,
        requestId: crypto.randomUUID(),
        grantId: '',
        grantRevision: 0,
        recordActivity: activityRecorder(c),
        userScope: 'all',
        capture,
        requestHost: () => requestHost(c),
        uploadBody,
        webInput,
      } : null
    },
    // The existing session model grants every registered permission to administrators.
    allows: async ({ principal }, definition) => principal.role === 'admin' && definition.permission === action.permission,
    checkVersion,
    audit: async ({ env, principal, requestId }, definition) => {
      if (definition.risk === 'read') {
        await logAudit(env.DB, principal.id, definition.id, 'admin_action', null, { source: 'web', requestId })
      }
      // Mutation services write their own audit in their database transaction.
      c.set('adminActionAudited', true)
    },
  })
}
