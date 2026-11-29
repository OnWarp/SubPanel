export type TrafficLedgerData = {
  quotaKind?: 'finite' | 'unlimited' | 'unknown'
  quotaBytes?: number | null
  trafficGrants?: { id: string; bytes: number; effective: boolean; revokedAt: number | null }[]
}

export function formatQuotaBytes(bytes: number) {
  return `${bytes.toLocaleString()} 字节`
}
