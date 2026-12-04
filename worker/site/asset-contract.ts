export const LOGO_MAX_BYTES = 2 * 1024 * 1024
export const FAVICON_MAX_BYTES = 512 * 1024

export const ASSET_ID = /^ast_[0-9a-f]{64}$/u
const ASSET_ROOT = '/api/public/site/assets'
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export function assetRetentionDeadline(now = Date.now()) {
  return new Date(now + RETENTION_MS).toISOString()
}

export function brandAssetPath(id: string | null): string | null {
  return id && ASSET_ID.test(id) ? `${ASSET_ROOT}/${id.slice(4)}` : null
}
