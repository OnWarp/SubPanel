import { queryFirst, type AppDatabase } from '../db/db.js'
import { readSiteSettingsRow } from './settings-service.js'

type DomainPurpose = 'panel' | 'subscription'

// A later failed re-check sets verification_status to failed and keeps
// verified_at. Link generation follows that same rule as the previous origin.
const VERIFIED_HOST = `SELECT d.hostname AS hostname FROM domain_bindings b
  JOIN domains d ON d.id = b.domain_id
  WHERE b.purpose = ? AND b.enabled = 1 AND d.verified_at IS NOT NULL AND d.retired_at IS NULL
    AND (d.access_scope = 'both' OR d.access_scope = ?)`

function hasAsciiControlOrSpace(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) <= 0x20) return true
  }
  return false
}

export function normalizeAppPath(path: string): string | null {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2048) return null
  if (hasAsciiControlOrSpace(path) || path.includes('\\') || path.includes('://') || path.startsWith('//')) return null
  if (path.includes('?') || path.includes('#')) return null
  const pathname = path.startsWith('/') ? path : `/${path}`
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return null
  if (pathname.split('/').some((part) => part === '.' || part === '..')) return null
  return pathname
}

async function hostnameFor(db: AppDatabase, purpose: DomainPurpose, id: string | null): Promise<string | null> {
  if (id) {
    const selected = await queryFirst<{ hostname: string }>(
      db.prepare(`${VERIFIED_HOST} AND b.id = ?`).bind(purpose, purpose, id),
    )
    if (selected) return selected.hostname
  }
  const primary = await queryFirst<{ hostname: string }>(
    db.prepare(`${VERIFIED_HOST} AND b.is_primary = 1`).bind(purpose, purpose),
  )
  return primary?.hostname ?? null
}

// Absolute origins come from site_settings when that row names a verified
// domain, and otherwise from the legacy primary binding. The request Host
// is never consulted.
export async function configuredOrigin(db: AppDatabase, purpose: DomainPurpose): Promise<string | null> {
  const settings = await readSiteSettingsRow(db)
  const protocol = settings?.protocol === 'http' ? 'http' : 'https'
  const basePath = settings?.basePath && settings.basePath !== '/' ? settings.basePath : ''
  const id = settings
    ? (purpose === 'panel' ? settings.primaryDomainId : settings.subscriptionDomainId)
    : null
  const hostname = await hostnameFor(db, purpose, id)
  if (!hostname) return null
  return `${protocol}://${hostname}${basePath}`
}

function joinConfigured(origin: string | null, path: string): string | null {
  if (!origin) return null
  const normalized = normalizeAppPath(path)
  if (!normalized) return null
  return normalized === '/' ? `${origin}/` : `${origin}${normalized}`
}

export class SiteUrlService {
  private readonly db: AppDatabase

  constructor(db: AppDatabase) {
    this.db = db
  }

  async panelUrl(path: string): Promise<string | null> {
    return joinConfigured(await configuredOrigin(this.db, 'panel'), path)
  }

  async subscriptionUrl(path: string): Promise<string | null> {
    return joinConfigured(await configuredOrigin(this.db, 'subscription'), path)
  }

  // P0 has no separate asset host. Public files use the panel origin.
  async publicAssetUrl(path: string): Promise<string | null> {
    return this.panelUrl(path)
  }
}
