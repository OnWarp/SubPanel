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
