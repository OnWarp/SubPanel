export type UpstreamPreviewNode = {
  displayName: string
  server: string
  port: number
  protocol: string
  regionLabel: 'jp' | 'sg' | 'us' | 'tw' | 'hk' | 'eu' | 'apac' | 'other' | null
}

export type UpstreamNodePreview = {
  nodes: UpstreamPreviewNode[]
  emptyReason: 'never-synced' | 'no-workspace' | 'no-nodes' | null
}
