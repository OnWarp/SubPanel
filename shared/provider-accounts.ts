export const MITCE_API_KEY_PATTERN = /^akp_[0-9a-f]{64}$/

export type ProviderAccount = {
  id: string
  name: string
  autoProvisionEnabled: boolean
  apiKeyConfigured: boolean
  apiKeyMasked: string
  status: 'untested' | 'connected' | 'failed'
  lastTestedAt: string | null
  lastTestMessage: string | null
  balanceMicroUsd: number | null
  workspaceCount: number | null
  createdAt: string
}

export const MITCE_API_BASE = 'https://console.mitce.io/api/v1'
