export type OverviewAvailability = 'available' | 'unavailable'
type GroupAvailability = OverviewAvailability | 'partial'

export type RefreshJob = {
  id: string
  status: 'queued' | 'running' | 'success' | 'partial' | 'failed' | 'interrupted' | 'empty'
  trigger: 'manual' | 'scheduled'
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  busy: number
  completed: number
  total: number
  succeeded: number
  failed: number
  skipped: number
  errorCode: string | null
}

type NodeRefresh = {
  current: RefreshJob | null
  lastCompleted: RefreshJob | null
  lastAttempt: RefreshJob | null
  lastAllSucceededAt: string | null
}

export type NotificationOverviewState = 'unconfigured' | 'awaiting_delivery' | 'sent' | 'failed' | 'unavailable'

export type OverviewSystemStatus = {
  id: 'sources' | 'scheduler' | 'database' | 'notifications'
  state: 'normal' | 'error' | 'disabled' | 'no_data' | 'stale'
  collectedAt: string
  availability: 'available' | 'disabled' | 'no_data'
  readAvailability?: OverviewAvailability
  reason?: string
  observedAt?: string
  startedAt?: string
  sourceId?: string
  notificationState?: NotificationOverviewState
}

export type AdminOverview = {
  generatedAt: string
  availability: OverviewAvailability
  metrics: {
    collectedAt: string
    availability: GroupAvailability
    totalNodes: number | null
    enabledNodes: number | null
    enabledSources: number | null
    totalUsers: number | null
    enabledUsers: number | null
    expiringPlans: number | null
  }
  nodeRefresh: { collectedAt: string; availability: OverviewAvailability; data: NodeRefresh | null }
  attentionItems: {
    collectedAt: string
    availability: GroupAvailability
    sourceFailures: number | null
    expiringPlans: number | null
  }
  systemStatuses: OverviewSystemStatus[]
  subscriptionAccess: { collectedAt: string; availability: 'no_data' }
}

export type OverviewProviderUsage = {
  usedBytes: number
  quotaBytes: number | null
  measuredSlots: number
  latestCapturedAt: number
}

export type OverviewRemoteSources = {
  total: number
  enabled: number
  recent: {
    id: string
    name: string
    enabled: boolean
    lastAttemptAt: string | null
    failed: boolean
  }[]
}
