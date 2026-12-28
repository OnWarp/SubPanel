// User-facing product shape from GET /api/me/distribution (frozen contract).
// Static plans carry null traffic/device fields and no regions list; the UI
// degrades to the existing node-count presentation for them.
export type DistributionProduct = {
  instanceId: string
  planName: string
  region: string | null
  trafficGb: number | null
  usedGb: number | null
  deviceLimit: number | null
  expiresAt: number | null
  status: string
  regions?: string[]
  message?: string
}

const regionLabels: Record<string, string> = {
  jp: '日本', sg: '新加坡', us: '美国', tw: '台湾', hk: '香港', kr: '韩国',
  eu: '欧洲', apac: '亚太', de: '德国', gb: '英国', uk: '英国', au: '澳大利亚',
  ca: '加拿大', in: '印度', nl: '荷兰', fr: '法国', other: '其他',
}

export function regionLabel(region: string | null | undefined): string {
  if (!region) return '—'
  return regionLabels[region.toLowerCase()] ?? region
}

export function formatGb(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (value > 0 && value < 1) return `${Math.round(value * 1024)} MB`
  const rounded = Math.round(value * 10) / 10
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} GB`
}

/** Usage percent clamped to 0–100, or null when either side is unknown. */
export function usagePercent(product: Pick<DistributionProduct, 'trafficGb' | 'usedGb'>): number | null {
  if (!product.trafficGb || product.usedGb === null) return null
  return Math.min(100, Math.max(0, Math.round(product.usedGb * 100 / product.trafficGb)))
}

const statusLabels: Record<string, string> = {
  active: '有效', provisioning: '开通中', failed: '开通失败', paused: '已暂停',
  expired: '已过期', pending: '待生效', plan_disabled: '套餐停用', disabled: '已停用',
}

export function productStatusLabel(status: string): string {
  return statusLabels[status] ?? '未知状态'
}

export function productStatusTone(status: string): 'success' | 'warning' | 'danger' | 'muted' | 'info' {
  if (status === 'active') return 'success'
  if (status === 'provisioning' || status === 'pending') return 'info'
  if (status === 'failed') return 'danger'
  if (status === 'expired' || status === 'disabled') return 'muted'
  return 'warning'
}

/** Supply-backed products carry a regions list; static plans never do. */
export function isSupplyProduct(product: DistributionProduct | undefined): product is DistributionProduct {
  return Boolean(product && Array.isArray(product.regions))
}

/** Tolerate an older backend: anything malformed becomes an empty list. */
export function normalizeDistribution(value: unknown): DistributionProduct[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is DistributionProduct => {
    if (!item || typeof item !== 'object') return false
    const row = item as Record<string, unknown>
    return typeof row.instanceId === 'string' && typeof row.planName === 'string'
      && typeof row.status === 'string'
  }).map(item => ({
    ...item,
    region: typeof item.region === 'string' ? item.region : null,
    trafficGb: typeof item.trafficGb === 'number' ? item.trafficGb : null,
    usedGb: typeof item.usedGb === 'number' ? item.usedGb : null,
    deviceLimit: typeof item.deviceLimit === 'number' ? item.deviceLimit : null,
    expiresAt: typeof item.expiresAt === 'number' ? item.expiresAt : null,
    regions: Array.isArray(item.regions) ? item.regions.filter((r): r is string => typeof r === 'string') : undefined,
    message: typeof item.message === 'string' ? item.message : undefined,
  }))
}
