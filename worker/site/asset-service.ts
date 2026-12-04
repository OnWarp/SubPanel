import { apiError } from '../platform/api-error.js'
import { assetRetentionDeadline, brandAssetPath } from './asset-contract.js'
import { kindLimit, sanitizeBrandImage, type BrandImageKind } from './image-codec.js'

const CLEANUP_LEASE_MS = 30 * 60 * 1000

async function readUpload(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) throw apiError(400, 'VALIDATION_FAILED', '请选择图片文件', { field: 'file' })
  const reader = body.getReader()
  const bytes = new Uint8Array(limit)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return bytes.subarray(0, length)
      if (length + value.length > limit) {
        await reader.cancel()
        throw apiError(413, 'FILE_TOO_LARGE', '图片超过大小限制', { field: 'file' })
      }
      bytes.set(value, length)
      length += value.length
    }
  } finally {
    reader.releaseLock()
  }
}

export class AssetService {
  private readonly db: D1Database
  private readonly kv: KVNamespace

  constructor(db: D1Database, kv: KVNamespace) {
    this.db = db
    this.kv = kv
  }

  async upload(kind: BrandImageKind, body: ReadableStream<Uint8Array> | null) {
    const { bytes, mime } = await sanitizeBrandImage(kind, await readUpload(body, kindLimit(kind)))
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
    const id = `ast_${hash}`
    const storageKey = `site-asset:${hash}`
    const retainUntil = assetRetentionDeadline()
    const extendRetention = () => this.db.prepare(`UPDATE site_assets SET retain_until = ?
      WHERE id = ? AND cleanup_claim IS NULL RETURNING id`).bind(retainUntil, id).first()
    if (!await extendRetention()) {
      const row = await this.db.prepare('SELECT id FROM site_assets WHERE id = ?').bind(id).first()
      if (row) throw apiError(409, 'ASSET_CLEANUP_IN_PROGRESS', '该图片正在清理，请稍后重试')
      await this.kv.put(storageKey, bytes)
      await this.db.prepare(`INSERT INTO site_assets (id, storage_key, mime, size, hash, created_at, retain_until)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
        .bind(id, storageKey, mime, bytes.length, hash, new Date().toISOString(), retainUntil).run()
    }
    return { id, url: brandAssetPath(id), mime, size: bytes.length }
  }

  async cleanup(now = Date.now()) {
    // The lease outlasts the scheduled invocation. If it stops halfway through,
    // a later invocation can retry the same KV deletion before dropping the row.
    const claim = new Date(now + CLEANUP_LEASE_MS).toISOString()
    const cutoff = new Date(now).toISOString()
    const { results } = await this.db.prepare(`UPDATE site_assets SET cleanup_claim = ?
      WHERE id IN (SELECT id FROM site_assets AS asset WHERE retain_until <= ?
        AND (cleanup_claim IS NULL OR cleanup_claim <= ?)
        AND NOT EXISTS (SELECT 1 FROM site_settings
          WHERE asset.id IN (logo_asset_id, logo_dark_asset_id, favicon_asset_id))
        ORDER BY retain_until LIMIT 10)
      RETURNING id, storage_key AS storageKey`).bind(claim, cutoff, cutoff)
      .all<{ id: string; storageKey: string }>()
    for (const asset of results) {
      await this.kv.delete(asset.storageKey)
      await this.db.prepare('DELETE FROM site_assets WHERE id = ? AND cleanup_claim = ?')
        .bind(asset.id, claim).run()
    }
  }

  async get(hash: string) {
    if (!/^[0-9a-f]{64}$/u.test(hash)) return null
    const asset = await this.db.prepare('SELECT mime, storage_key AS storageKey FROM site_assets WHERE id = ?')
      .bind(`ast_${hash}`).first<{ mime: string; storageKey: string }>()
    if (!asset) return null
    const body = await this.kv.get(asset.storageKey, 'stream')
    return body ? { body, mime: asset.mime } : null
  }
}
