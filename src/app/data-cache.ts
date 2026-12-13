type Flight = { controller: AbortController; consumers: number; invalidated: boolean; result: Promise<unknown> }

export const superseded = Symbol('invalidated request')

const entries = new Map<string, unknown>()
const flights = new Map<string, Flight>()

export function requestPath(path: string) {
  return new URL(path, 'https://subpanel.invalid').pathname.replace(/\/$/, '')
}

export function inFamily(path: string, family: string) {
  return path === family || path.startsWith(family + '/')
}

// Several display routes also perform maintenance writes. Their GETs must reach the server.
const excludedPaths = [
  '/api/admin/site/settings', '/api/bootstrap', '/api/account', '/api/account/profile', '/api/login', '/api/setup',
  '/api/admin/system/notifications', '/api/admin/system/user-navigation', '/api/admin/system/user-settings', '/api/user/navigation', '/api/user/settings',
  '/api/admin/overview', '/api/admin/catalog/refresh-jobs',
  '/api/admin/invites', '/api/admin/invitations',
  '/api/admin/subscriptions', '/api/account/subscriptions',
  '/api/me/plans', '/api/me/home-shortcuts', '/api/admin/system/home-shortcuts',
  // Permission-gated content is displayed only after a fresh server decision.
  '/api/kb', '/api/apps',
]

// One-time sensitive deliveries (N06): the response is a plaintext secret that
// must never enter the generic cache — not the in-memory map, not the
// sessionStorage persistence, and not the restore path.
const sensitiveFamilies = ['/api/admin/plan-deliveries']

export function sensitivePath(path: string) {
  const url = requestPath(path)
  return sensitiveFamilies.some((family) => inFamily(url, family))
}

export function cacheable(path: string) {
  if (!path.startsWith('/api/')) return false
  const url = requestPath(path)
  if (sensitivePath(url)) return false
  // The overview and list display snapshots via watchApi while revalidating
  // on every mount, since plan state can flip at expiry.
  if (url === '/api/me/plans') return true
  return !excludedPaths.includes(url) && !excludedPaths.some(prefix => url.startsWith(prefix + '/'))
    && !['/api/register', '/api/password', '/api/invites', '/api/s']
      .some((family) => inFamily(url, family)) && !/^\/api\/shares\/[^/]+\/(meta|verify|export)$/.test(url)
}

export function cacheKey(path: string, init: RequestInit) {
  return JSON.stringify([path, Array.from(new Headers(init.headers).entries()).sort(), init.cache, init.mode, init.redirect,
    init.integrity, init.referrer, init.referrerPolicy, init.keepalive])
}

export function cachedValue<T>(key: string): T | undefined {
  return entries.get(key) as T | undefined
}

// Cross-load persistence. The in-memory Map dies with every full page load,
// which is why every reload re-spins each section even though the data was
// just fetched. Cacheable entries are also written to sessionStorage
// (tab-scoped, gone when the tab closes) and restored when the session
// identity becomes known. Entries are tagged with the identity that wrote
// them and only restored for that same identity, and they expire after
// PERSIST_TTL_MS. A restored value is only ever displayed while the page
// revalidates (api() always fetches fresh on mount), so it can show data at
// most PERSIST_TTL_MS old for about one request round-trip.
const PERSIST_KEY = 'subpanel:data-cache:v1'
const PERSIST_TTL_MS = 5 * 60 * 1000
const PERSIST_MAX_ENTRIES = 200

type PersistedEntry = { identity: string, at: number, value: unknown }

let persistIdentity = ''

export function setPersistIdentity(identity: string) {
  persistIdentity = identity
}

function readPersisted(): Record<string, PersistedEntry> {
  if (typeof sessionStorage === 'undefined') return {}
  try {
    const raw = sessionStorage.getItem(PERSIST_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const store: Record<string, PersistedEntry> = {}
    for (const [key, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue
      const candidate = entry as Partial<PersistedEntry>
      if (typeof candidate.identity !== 'string' || typeof candidate.at !== 'number' || !('value' in candidate)) continue
      store[key] = { identity: candidate.identity, at: candidate.at, value: candidate.value }
    }
    return store
  } catch {
    return {}
  }
}

function writePersisted(store: Record<string, PersistedEntry>) {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(PERSIST_KEY, JSON.stringify(store))
  } catch {
    // Storage full or unavailable (private mode): the in-memory cache keeps
    // working; persistence is best-effort.
  }
}

function persistEntry(key: string, value: unknown) {
  if (!persistIdentity) return
  // N06: sensitive deliveries are never persisted, even if a future caller
  // routes them through the generic cache.
  if (sensitivePath(requestPath(JSON.parse(key)[0]))) return
  const store = readPersisted()
  store[key] = { identity: persistIdentity, at: Date.now(), value }
  const keys = Object.keys(store)
  if (keys.length > PERSIST_MAX_ENTRIES) {
    keys.sort((a, b) => store[a].at - store[b].at)
    for (const oldest of keys.slice(0, keys.length - PERSIST_MAX_ENTRIES)) delete store[oldest]
  }
  writePersisted(store)
}

export function restorePersistedCache(identity: string) {
  if (!identity) return
  // N06: purge persisted copies of sensitive deliveries written by older
  // versions before restoring anything.
  dropPersisted((key) => sensitivePath(requestPath(JSON.parse(key)[0])))
  const store = readPersisted()
  const now = Date.now()
  for (const [key, entry] of Object.entries(store)) {
    if (entry.identity !== identity || now - entry.at > PERSIST_TTL_MS) continue
    if (!entries.has(key)) entries.set(key, entry.value)
  }
}

function dropPersisted(matches: (key: string) => boolean) {
  const store = readPersisted()
  let changed = false
  for (const key of Object.keys(store)) {
    if (!matches(key)) continue
    delete store[key]
    changed = true
  }
  if (changed) writePersisted(store)
}

export function invalidateCache(families?: readonly string[]) {
  const matches = (key: string) => !families || families.some((family) => inFamily(requestPath(JSON.parse(key)[0]), family))
  for (const key of entries.keys()) if (matches(key)) entries.delete(key)
  // An invalidated request cannot publish or refill the cache.
  for (const [key, flight] of flights) {
    if (!matches(key)) continue
    flight.invalidated = true
    flights.delete(key)
  }
  // A related write invalidates the persisted copy too, or a reload would
  // resurrect the stale value for one render. A full invalidation (no
  // families) only follows a session change: persisted entries stay, because
  // they are identity-tagged and only restored for the same identity.
  if (families) dropPersisted(matches)
}

// Object property order is incidental in JSON; array order is part of the data.
function sameData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]))
}

export function cachedRequest<T>(key: string, signal: AbortSignal | null | undefined, fetchData: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  let flight = flights.get(key)
  if (!flight) {
    const controller = new AbortController()
    const current: Flight = {
      controller,
      consumers: 0,
      invalidated: false,
      result: Promise.resolve().then(() => fetchData(controller.signal)).then((value) => {
        if (controller.signal.aborted) throw controller.signal.reason
        if (current.invalidated) throw superseded
        const previous = entries.get(key)
        if (sameData(previous, value)) return previous
        entries.set(key, value)
        persistEntry(key, value)
        return value
      }).finally(() => {
        if (flights.get(key) === current) flights.delete(key)
      }),
    }
    flights.set(key, current)
    flight = current
  }

  const current = flight
  current.consumers++
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal?.removeEventListener('abort', abort)
      current.consumers--
    }
    const abort = () => {
      cleanup()
      if (current.consumers === 0) {
        if (flights.get(key) === current) flights.delete(key)
        current.controller.abort()
      }
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    current.result.then(
      (value) => { if (!signal?.aborted) { cleanup(); resolve(value as T) } },
      (error) => { if (!signal?.aborted) { cleanup(); reject(current.invalidated ? superseded : error) } },
    )
  })
}
