import { env } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import { fetchRemoteTextWithPolicy } from '../../../worker/catalog/egress-policy.js'
import { createToken } from '../../../worker/delivery/service.js'
import { decryptText, getOrCreateCryptoMaterial, randomToken, readCryptoMaterial } from '../../../worker/platform/crypto.js'

it('requires both Worker secrets and round-trips a subscription token without KV fallback', async () => {
  const kv = { get: vi.fn(), put: vi.fn() } as unknown as KVNamespace
  const strict = { REQUIRE_WORKER_SECRETS: 'true' }
  const encryptionKey = randomToken()
  const sessionKey = randomToken()
  for (const secrets of [strict, { ...strict, DATA_ENCRYPTION_KEY: encryptionKey }, { ...strict, SESSION_KEY: sessionKey }]) {
    await expect(getOrCreateCryptoMaterial(kv, secrets)).rejects.toThrow('Crypto material is corrupt')
  }

  const bindings = {
    REQUIRE_WORKER_SECRETS: env.REQUIRE_WORKER_SECRETS,
    DATA_ENCRYPTION_KEY: env.DATA_ENCRYPTION_KEY,
    SESSION_KEY: env.SESSION_KEY,
  }
  try {
    Object.assign(env, { ...strict, DATA_ENCRYPTION_KEY: encryptionKey, SESSION_KEY: sessionKey })
    const token = randomToken()
    const { encryptedToken } = await createToken(kv, token)
    const material = await readCryptoMaterial(kv)
    expect(await decryptText(encryptedToken, material.encryptionKey) === token).toBe(true)
    expect(kv.get).not.toHaveBeenCalled()
    expect(kv.put).not.toHaveBeenCalled()
  } finally {
    Object.assign(env, bindings)
  }
})

it('checks the origin allowlist again after a gateway redirect', async () => {
  const gatewayFetch = vi.fn().mockResolvedValueOnce(new Response(null, {
    status: 302,
    headers: { location: 'https://blocked.example/feed' },
  })).mockResolvedValueOnce(new Response('gateway fixture'))
  const bindings = {
    REQUIRE_WORKER_SECRETS: env.REQUIRE_WORKER_SECRETS,
    REMOTE_FETCH_ORIGINS: env.REMOTE_FETCH_ORIGINS,
    REMOTE_FETCH_GATEWAY: env.REMOTE_FETCH_GATEWAY,
  }
  try {
    Object.assign(env, {
      REQUIRE_WORKER_SECRETS: 'true',
      REMOTE_FETCH_ORIGINS: 'https://allowed.example',
      REMOTE_FETCH_GATEWAY: { fetch: gatewayFetch },
    })
    const headers = {}
    await expect(fetchRemoteTextWithPolicy({ url: 'https://blocked.example/feed', headers }))
      .rejects.toMatchObject({ code: 'REMOTE_FETCH_FAILED' })
    expect(gatewayFetch).not.toHaveBeenCalled()
    const request = { url: 'https://allowed.example/feed', headers }
    await expect(fetchRemoteTextWithPolicy(request)).rejects.toMatchObject({ code: 'REMOTE_FETCH_FAILED' })
    await expect(fetchRemoteTextWithPolicy(request)).resolves.toMatchObject({ text: 'gateway fixture' })
    expect(gatewayFetch).toHaveBeenCalledTimes(2)
  } finally {
    Object.assign(env, bindings)
  }
})
