import { assertFixedResolverName, buildSafeProbeInit, withProbeSlot } from './probe-guard.js'

export const TXT_LABEL = '_subpanel-challenge'
export const TXT_PREFIX = 'subpanel-verify='
const DOH_URL = 'https://cloudflare-dns.com/dns-query'
const MAX_BODY = 64 * 1024

export function txtRecordName(hostname: string): string {
  return `${TXT_LABEL}.${hostname}`
}

export function txtRecordValue(nonce: string): string {
  return `${TXT_PREFIX}${nonce}`
}

export function nonceFromTxt(record: string): string | null {
  const cleaned = record.trim().replace(/^"(.*)"$/u, '$1').trim()
  if (!cleaned.startsWith(TXT_PREFIX)) return null
  const nonce = cleaned.slice(TXT_PREFIX.length)
  return /^[A-Za-z0-9_-]{43}$/u.test(nonce) ? nonce : null
}

type DohAnswer = { data?: string }

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY) {
        void reader.cancel().catch(() => undefined)
        throw new Error('DNS response too large')
      }
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    reader.releaseLock()
  }
}

async function dohQuery(url: string, fetchImpl: typeof fetch): Promise<DohAnswer[]> {
  const response = await fetchImpl(url, buildSafeProbeInit())
  if (!response.ok) return []
  if (response.url !== url) return []
  const body = JSON.parse(await readLimited(response)) as { Answer?: DohAnswer[] }
  return body.Answer ?? []
}

export async function resolveTxt(name: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  assertFixedResolverName(name)
  const url = `${DOH_URL}?name=${encodeURIComponent(name)}&type=TXT`
  return withProbeSlot(async () => {
    const answers = await dohQuery(url, fetchImpl)
    return answers.map((item) => (item.data ?? '').trim()).filter(Boolean)
  })
}

export async function resolveAddresses(hostname: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  if (!/^[a-z0-9.-]+$/u.test(hostname) || hostname.includes('..') || hostname.startsWith('.')) {
    throw new Error('Refusing to resolve an unexpected hostname')
  }
  return withProbeSlot(async () => {
    const addresses: string[] = []
    for (const type of ['A', 'AAAA']) {
      const url = `${DOH_URL}?name=${encodeURIComponent(hostname)}&type=${type}`
      const answers = await dohQuery(url, fetchImpl)
      for (const item of answers) {
        const data = (item.data ?? '').trim()
        if (data) addresses.push(data)
      }
    }
    return addresses
  })
}
