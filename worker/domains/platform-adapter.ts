// Optional deployment-platform listing. Manual domain entry does not need it.
// The request host is fixed. A missing token or zone id leaves the adapter off.

const CLOUDFLARE_HOST = 'https://api.cloudflare.com'
const ZONE_ID = /^[a-f0-9]{32}$/u

export type PlatformDomainAdapter = {
  available: boolean
  listHostnames(): Promise<string[]>
}

type PlatformEnv = {
  PLATFORM_DOMAIN_API_TOKEN?: string
  PLATFORM_DOMAIN_ZONE_ID?: string
}

const unavailable: PlatformDomainAdapter = {
  available: false,
  async listHostnames() {
    return []
  },
}

export function platformDomainAdapter(env: PlatformEnv, fetchImpl: typeof fetch = fetch): PlatformDomainAdapter {
  const token = env.PLATFORM_DOMAIN_API_TOKEN?.trim() ?? ''
  const zoneId = env.PLATFORM_DOMAIN_ZONE_ID?.trim() ?? ''
  if (!token || !ZONE_ID.test(zoneId)) return unavailable
  return {
    available: true,
    async listHostnames() {
      const url = `${CLOUDFLARE_HOST}/client/v4/zones/${zoneId}/custom_hostnames?per_page=50`
      const response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'error',
        headers: { accept: 'application/json', authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5_000),
      })
      if (!response.ok || response.url !== url) return []
      const body = await response.json() as { result?: Array<{ hostname?: string }> }
      return (body.result ?? []).flatMap((item) => (typeof item.hostname === 'string' ? [item.hostname.toLowerCase()] : []))
    },
  }
}
