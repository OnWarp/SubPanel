import { recordActivity } from '../activity/events.js'
import { Hono } from 'hono'
import { z } from 'zod'
import { executeWebAction } from '../admin/actions/web.js'
import {
  emailDomainInput, emailDomainsCreate, emailDomainsDelete, emailDomainsList,
  invitationInput, invitationsCreate, invitationsDelete, invitationsDeletePermanent, invitationsList,
} from './registration-actions.js'
import type { AppEnv } from '../app-env.js'
import { getOrCreateCryptoMaterial } from '../platform/crypto.js'
import { readJson } from '../platform/http.js'
import {
  getPublicRegistrationConfig,
  registerUser,
  sendRegisterCode,
} from './registration.js'
import { emailInputSchema, passwordInputSchema, toPublicAccountUser, usernameInputSchema } from './schema.js'
import { createSessionToken, setSessionCookie } from './session.js'

const sendCodeSchema = z.object({ email: emailInputSchema })

const registerSchema = z.object({
  username: usernameInputSchema,
  password: passwordInputSchema,
  email: emailInputSchema,
  code: z.string().regex(/^\d{6}$/).optional(),
  inviteCode: z.string().trim().max(128).optional(),
})

export const registrationRoutes = new Hono<AppEnv>()

registrationRoutes.get('/register/config', async (c) => {
  return c.json(await getPublicRegistrationConfig(c.env))
})

registrationRoutes.post('/register/send-code', async (c) => {
  const input = await readJson(c, sendCodeSchema)
  const result = await sendRegisterCode(c.env, input.email, { sourceIp: c.req.header('cf-connecting-ip') ?? 'unknown' })
  return c.json({ ok: true, email: result.email })
})

registrationRoutes.post('/register', async (c) => {
  const input = await readJson(c, registerSchema)
  const user = await registerUser(c.env, {
    username: input.username,
    password: input.password,
    email: input.email,
    code: input.code,
    inviteCode: input.inviteCode,
  })
  recordActivity(c, { type: 'user.registered', subjectUserId: user.id, actorId: user.id, actorType: 'user',
    details: { registrationMethod: input.inviteCode ? 'invite' : 'email' } })
  // Registration logs the new user in immediately, like setup does.
  const material = await getOrCreateCryptoMaterial(c.env.DATA)
  setSessionCookie(c, await createSessionToken(user, material.sessionKey))
  return c.json({ user: toPublicAccountUser(user) }, 201)
})

export const adminRegistrationRoutes = new Hono<AppEnv>()

adminRegistrationRoutes.post('/invitations', async c => {
  const input = await readJson(c, invitationInput)
  let invitations: unknown
  await executeWebAction(c, invitationsCreate, { ...input, key: crypto.randomUUID() }, undefined,
    value => { invitations = (value as { codes: unknown }).codes })
  return c.json({ invitations }, 201)
})

adminRegistrationRoutes.get('/invitations', async c =>
  c.json(await executeWebAction(c, invitationsList, {})))

adminRegistrationRoutes.delete('/invitations/:id', async c => {
  await executeWebAction(c, invitationsDelete, { id: c.req.param('id') })
  return c.body(null, 204)
})

adminRegistrationRoutes.post('/invitations/:id/delete', async (c) => {
  await executeWebAction(c, invitationsDeletePermanent, { id: c.req.param('id') })
  return c.body(null, 204)
})

adminRegistrationRoutes.get('/email-domains', async c =>
  c.json(await executeWebAction(c, emailDomainsList, {})))

adminRegistrationRoutes.post('/email-domains', async c => {
  const input = await readJson(c, emailDomainInput)
  return c.json(await executeWebAction(c, emailDomainsCreate, { ...input, key: crypto.randomUUID() }), 201)
})

adminRegistrationRoutes.delete('/email-domains/:domain', async c => {
  await executeWebAction(c, emailDomainsDelete, { domain: c.req.param('domain') })
  return c.body(null, 204)
})
