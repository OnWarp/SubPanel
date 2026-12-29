// TypeScript wire shapes generated from the selected Mitce User API v1.0.0 operations.
// OpenAPI value constraints (such as formats and ranges) remain server-validated.

export type AnnouncementFeed = {
  announcements: Array<{
    audience: 'all' | 'guest' | 'authenticated'
    bodyEn: string
    bodyJa: string
    bodyZh: string
    decoration: 'none' | 'glyph' | 'fluted' | 'prism' | 'arc'
    dismissPolicy: 'version' | 'session' | 'persistent'
    endsAt: TimestampMs | null
    format: 'banner' | 'topbar' | 'dialog'
    id: string
    linkLabelEn: string
    linkLabelJa: string
    linkLabelZh: string
    linkUrl: string
    pages: Array<'login' | 'register' | 'register-verify' | 'forgot-password' | 'reset-password' | 'email-sign-in' | 'welcome' | 'networks' | 'network-create' | 'network-detail' | 'configurations' | 'usage' | 'usage-quotas' | 'billing' | 'topup' | 'subscription' | 'billing-documents' | 'billing-transactions' | 'affiliate' | 'support' | 'feedback' | 'workspaces' | 'notifications' | 'profile'>
    severity: 'info' | 'warning' | 'critical'
    startsAt: TimestampMs
    titleEn: string
    titleJa: string
    titleZh: string
    tone: 'neutral' | 'brand' | 'info' | 'success' | 'warning' | 'destructive' | 'violet'
    version: number
  }>
  nextChangeAt: TimestampMs | null
  serverNow: TimestampMs
}

export type CatalogCountryRegionsResponse = {
  regions: Array<CatalogDeploymentRegion>
}

export type CatalogCountrySummary = {
  code: string
  name: string
}

export type CatalogDeploymentProtocol = {
  appliedRevision: number
  description: {
    en: string
    ja: string
    "zh-TW": string
  }
  id: string
  name: string
  protocol: 'hysteria2' | 'vless-reality-grpc' | 'vless-reality' | 'tuic' | 'shadowsocks2022' | 'anytls' | 'naive' | 'snell'
}

export type CatalogDeploymentRegion = {
  available: boolean
  baseRate: NonNegativeMicroUsd
  city: string
  code: string
  id: string
}

export type CatalogNetworkOption = {
  created: TimestampMs
  enabled: boolean
  id: string
  is_default: boolean
  traffic_surcharge: NonNegativeMicroUsd
  updated: TimestampMs
  value: number
  version: Version
}

export type CatalogProtocolsResponse = {
  protocols: Array<CatalogDeploymentProtocol>
}

export type CatalogRegionalSpeedOptions = {
  id: string
  speedOptions: Array<CatalogNetworkOption>
}

export type CatalogResponse = {
  countries: Array<CatalogCountrySummary>
  ipOptions: Array<CatalogNetworkOption>
}

export type CatalogSpeedOptionsResponse = {
  regions: Array<CatalogRegionalSpeedOptions>
}

export type CustomerNetworkTraffic = {
  asOf: TimestampMs
  buckets: Array<{
    current: boolean
    downloadBytes: number | null
    end: TimestampMs
    start: TimestampMs
    uploadBytes: number | null
  }>
  end: TimestampMs
  networkNumber: PublicNumber
  resolution: 'hour' | 'day'
  start: TimestampMs
  summary: {
    downloadBytes: number | null
    uploadBytes: number | null
  }
}

export type CustomerWorkspace = {
  billing_mode: 'plan' | 'payg'
  billing_version: Version
  color: 'gray' | 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'blue' | 'violet' | 'pink'
  connection_address: 'domain' | 'ip'
  created: TimestampMs
  deleted: boolean
  name: string
  network_count: number
  number: PublicNumber
  plan_name: string | null
  plan_paused: boolean
  subscription_active: boolean
}

export type DashboardResponse = {
  announcements: AnnouncementFeed | null
  feedbackEnabled: boolean
  revision: string
  user: DashboardUser
  workspaces: Array<CustomerWorkspace>
}

export type DashboardUser = {
  addressLine1: string | null
  addressLine2: string | null
  administrativeArea: string | null
  balance: MicroUsd
  billingHold: boolean
  city: string | null
  countryCode: string | null
  created: TimestampMs
  departmentIds: Array<string>
  disabled: boolean
  district: string | null
  email: string
  emailVerified: boolean
  firstName: string
  fullAdmin: boolean
  funded: boolean
  groupId: string | null
  guideStatus: 'pending' | 'deferred' | 'completed'
  hasActiveBudget: boolean
  id: string
  language: Locale
  lastName: string
  lowBalance: {
    lowBalanceEnabled: boolean
    lowBalanceThreshold: PositiveMicroUsd | null
  } | null
  networkCount: number
  networkLimit: number
  networkPrefix: string
  onboardingStatus: 'pending' | 'deferred' | 'completed'
  paygNetworkCount: number
  permissions: Array<string>
  postalCode: string | null
  preferencesRevision: string
  profileRevision: string
  profileTimeZone: string
  readOnlyView: boolean
  role: 'staff' | 'user'
  subscriptionActive: boolean
  timezone: string
  unreadNotifications: number
  workspaceLimit: number
}

export type GetAccountBudgetResponse = {
  amount: number | null
  charges: NonNegativeMicroUsd
  notifiedThreshold: 0 | 80 | 100
  pauseAtLimit: boolean
  periodEnd: TimestampMs
  periodStart: TimestampMs
  refunds: NonNegativeMicroUsd
  scope: 'account' | 'workspace'
  spent: MicroUsd
  version: number
  workspaceName: string | null
  workspaceNumber: PublicNumber | null
}

export type GetBillingOverviewResponse = {
  available: NonNegativeMicroUsd
  balance: MicroUsd
  charges: NonNegativeMicroUsd
  currentStatementNumber: PublicNumber | null
  outstanding: NonNegativeMicroUsd
  periodEnd: TimestampMs
  periodStart: TimestampMs
  purchases: MicroUsd
  refunds: NonNegativeMicroUsd
  total: MicroUsd
}

export type GetDailyBillingResponse = {
  days: Array<{
    amount: NonNegativeMicroUsd
    bytes: number
    day: TimestampMs
    downloadBytes: number
    planBytes: number
    uploadBytes: number
    waivedBytes: number
  }>
}

export type GetNetworkTrafficQuery = {
  resolution: 'hour' | 'day'
}

export type GetPaygRateResponse = {
  lowestRatePerGb: NonNegativeMicroUsd | null
}

export type GetProtocolsQuery = {
  regionId: Array<string>
}

export type GetTrafficPlanResponse = {
  allowanceResets: Array<{
    created: TimestampMs
    source: 'customer' | 'staff'
    usedBytesBefore: number
  }>
  canResetAllowance: boolean
  canSwitchToPayAsYouGo: boolean
  channels: Array<{
    available: boolean
    id: string
    name: string
    provider: 'usdt-trc20' | 'paypal' | 'hp-alipay' | 'hp-wxpay'
    reason: string | null
  }>
  continuePayAsYouGo: 'available' | 'needs_funds' | null
  currentPlan: {
    allowanceBytes: number
    annualPrice: number | null
    created: TimestampMs
    listed: boolean
    maxConcurrentIps: number
    maxSpeedMbps: number
    monthlyPrice: number | null
    name: string
    networkLimit: number
    number: PublicNumber
    quarterlyPrice: number | null
    resetPrice: number | null
    updated: TimestampMs
    version: number
  } | null
  deletedWorkspacesChargedAmount: MicroUsd
  discount: {
    code: string
    currentPeriodDiscounted: boolean
    kind: 'percent' | 'amount'
    lifetime: boolean
    periodsLeft: number | null
    planNumbers: Array<PublicNumber>
    status: 'pending' | 'active'
    value: number
  } | null
  mode: 'subscription' | 'pay_as_you_go' | 'subscription_paused'
  openInvoice: {
    allowanceBytes: number
    amount: NonNegativeMicroUsd
    deadline: TimestampMs
    discount: {
      amount: NonNegativeMicroUsd
      code: string
    } | null
    kind: 'plan_start' | 'plan_renewal' | 'plan_upgrade' | 'allowance_reset' | 'plan_change' | 'plan_extension'
    listPrice: NonNegativeMicroUsd
    number: PublicNumber
    paymentPending: boolean
    planName: string
    termMonths: 1 | 3 | 12
    workspaceNumber: PublicNumber
  } | null
  overdue: boolean
  payAsYouGo: {
    chargedPeriodEnd: TimestampMs
    chargedPeriodStart: TimestampMs
  }
  planNetworks: {
    count: number
    maxConcurrentIps: number
    maxSpeedMbps: number
  }
  planPausedNetworks: {
    count: number
    reason: 'allowance_exhausted' | 'plan_ended_unpaid' | 'term_unavailable'
    resuming: number
  } | null
  plans: Array<{
    allowanceBytes: number
    annualPrice: number | null
    created: TimestampMs
    listed: boolean
    maxConcurrentIps: number
    maxSpeedMbps: number
    monthlyPrice: number | null
    name: string
    networkLimit: number
    number: PublicNumber
    quarterlyPrice: number | null
    resetPrice: number | null
    updated: TimestampMs
    version: number
  }>
  purchases: Array<{
    allowanceBytes: number
    amount: NonNegativeMicroUsd
    cashAmount: NonNegativeMicroUsd
    created: TimestampMs
    discount: {
      amount: NonNegativeMicroUsd
      code: string
    } | null
    invoiceNumber: PublicNumber
    kind: 'plan_start' | 'plan_renewal' | 'plan_upgrade' | 'allowance_reset' | 'plan_change' | 'plan_extension'
    listPrice: NonNegativeMicroUsd
    maxConcurrentIps: number
    maxSpeedMbps: number
    netDue: NonNegativeMicroUsd
    networkLimit: number
    planName: string
    planNumber: PublicNumber
    planVersion: number
    resubscribed: boolean
    termMonths: 1 | 3 | 12
    termNumber: PublicNumber
    transactionNumber: PublicNumber | null
    unusedCreditAmount: NonNegativeMicroUsd
    windowNumber: PublicNumber | null
    workspaceNumber: PublicNumber | null
  }>
  readAt: TimestampMs
  readOnly: boolean
  renewalAmount: NonNegativeMicroUsd | null
  renewalPlan: {
    allowanceBytes: number
    annualPrice: number | null
    created: TimestampMs
    listed: boolean
    maxConcurrentIps: number
    maxSpeedMbps: number
    monthlyPrice: number | null
    name: string
    networkLimit: number
    number: PublicNumber
    quarterlyPrice: number | null
    resetPrice: number | null
    updated: TimestampMs
    version: number
  } | null
  renewalTermMonths: 1 | 3 | 12 | null
  resetAmount: number | null
  subscription: {
    anchorAt: TimestampMs
    cancelAtPeriodEnd: boolean
    created: TimestampMs
    currentTermNumber: PublicNumber
    currentWindowNumber: PublicNumber
    endedReason: 'cancelled' | 'unpaid' | 'switched' | 'refunded' | 'term_unavailable' | null
    planNumber: PublicNumber
    status: 'active' | 'past_due' | 'ended'
    updated: TimestampMs
    version: number
    workspaceNumber: PublicNumber
  } | null
  term: {
    allowanceBytes: number
    created: TimestampMs
    discounted: boolean
    end: TimestampMs
    listPrice: NonNegativeMicroUsd
    maxConcurrentIps: number
    maxSpeedMbps: number
    networkLimit: number
    number: PublicNumber
    planName: string
    planNumber: PublicNumber
    pricePaid: NonNegativeMicroUsd
    refunded: boolean
    start: TimestampMs
    startMonthIndex: number
    termMonths: 1 | 3 | 12
  } | null
  wallet: {
    available: NonNegativeMicroUsd
    balance: MicroUsd
  }
  window: {
    allowanceBytes: number
    allowancePausedAt: TimestampMs | null
    created: TimestampMs
    end: TimestampMs
    index: number
    number: PublicNumber
    remainingBytes: number
    start: TimestampMs
    termNumber: PublicNumber
    usedBytes: number
  } | null
  workspaceName: string
  workspaceNumber: PublicNumber
  workspaces: Array<{
    allowanceBytes: number | null
    billingMode: 'plan' | 'payg'
    billingVersion: number
    cancelAtPeriodEnd: boolean
    chargedAmount: MicroUsd
    color: 'gray' | 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'blue' | 'violet' | 'pink'
    endedReason: 'cancelled' | 'unpaid' | 'switched' | 'refunded' | 'term_unavailable' | null
    maxConcurrentIps: number
    maxSpeedMbps: number
    name: string
    networkLimit: number | null
    networks: number
    number: PublicNumber
    openInvoice: {
      allowanceBytes: number
      amount: NonNegativeMicroUsd
      deadline: TimestampMs
      discount: {
        amount: NonNegativeMicroUsd
        code: string
      } | null
      kind: 'plan_start' | 'plan_renewal' | 'plan_upgrade' | 'allowance_reset' | 'plan_change' | 'plan_extension'
      listPrice: NonNegativeMicroUsd
      number: PublicNumber
      paymentPending: boolean
      planName: string
      termMonths: 1 | 3 | 12
      workspaceNumber: PublicNumber
    } | null
    planName: string | null
    planNumber: PublicNumber | null
    planPausedNetworks: number
    remainingBytes: number | null
    subscriptionStatus: 'active' | 'past_due' | 'ended' | null
    termEnd: TimestampMs | null
    usedBytes: number
    windowEnd: TimestampMs | null
  }>
}

export type TrafficPlanCatalog = Pick<GetTrafficPlanResponse, 'plans' | 'workspaces'>

export type GetTrafficPlanStatusResponse = {
  canResetAllowance: boolean
  canSwitchToPayAsYouGo: boolean
  continuePayAsYouGo: 'available' | 'needs_funds' | null
  mode: 'subscription' | 'pay_as_you_go' | 'subscription_paused'
  openInvoice: {
    allowanceBytes: number
    amount: NonNegativeMicroUsd
    deadline: TimestampMs
    discount: {
      amount: NonNegativeMicroUsd
      code: string
    } | null
    kind: 'plan_start' | 'plan_renewal' | 'plan_upgrade' | 'allowance_reset' | 'plan_change' | 'plan_extension'
    listPrice: NonNegativeMicroUsd
    number: PublicNumber
    paymentPending: boolean
    planName: string
    termMonths: 1 | 3 | 12
    workspaceNumber: PublicNumber
  } | null
  overdue: boolean
  planPausedNetworks: {
    count: number
    reason: 'allowance_exhausted' | 'plan_ended_unpaid' | 'term_unavailable'
    resuming: number
  } | null
  readAt: TimestampMs
  readOnly: boolean
  renewalAmount: NonNegativeMicroUsd | null
  renewalPlan: {
    allowanceBytes: number
    annualPrice: number | null
    created: TimestampMs
    listed: boolean
    maxConcurrentIps: number
    maxSpeedMbps: number
    monthlyPrice: number | null
    name: string
    networkLimit: number
    number: PublicNumber
    quarterlyPrice: number | null
    resetPrice: number | null
    updated: TimestampMs
    version: number
  } | null
  renewalTermMonths: 1 | 3 | 12 | null
  resetAmount: number | null
  subscription: {
    anchorAt: TimestampMs
    cancelAtPeriodEnd: boolean
    created: TimestampMs
    currentTermNumber: PublicNumber
    currentWindowNumber: PublicNumber
    endedReason: 'cancelled' | 'unpaid' | 'switched' | 'refunded' | 'term_unavailable' | null
    planNumber: PublicNumber
    status: 'active' | 'past_due' | 'ended'
    updated: TimestampMs
    version: number
    workspaceNumber: PublicNumber
  } | null
  term: {
    allowanceBytes: number
    created: TimestampMs
    end: TimestampMs
    listPrice: NonNegativeMicroUsd
    maxConcurrentIps: number
    maxSpeedMbps: number
    networkLimit: number
    number: PublicNumber
    planName: string
    planNumber: PublicNumber
    pricePaid: NonNegativeMicroUsd
    start: TimestampMs
    startMonthIndex: number
    termMonths: 1 | 3 | 12
  } | null
  wallet: {
    available: NonNegativeMicroUsd
    balance: MicroUsd
  }
  window: {
    allowanceBytes: number
    allowancePausedAt: TimestampMs | null
    created: TimestampMs
    end: TimestampMs
    index: number
    number: PublicNumber
    remainingBytes: number
    start: TimestampMs
    termNumber: PublicNumber
    usedBytes: number
  } | null
  workspaceName: string
  workspaceNumber: PublicNumber
}

export type ListNetworkUsageQuery = {
  locale?: Locale
  page?: string
  q?: string
}

export type Locale = 'en' | 'zh-TW' | 'ja'

export type MicroUsd = number

export type NetworkProvisionRequest = {
  ipOptionId: string
  ipOptionVersion: number
  items: Array<{
    quantity: number
    rate: number
    regionId: string
    speedOptionId: string
    speedOptionVersion: number
  }>
  namePrefix: string
  protocolId: Uuid
  protocolRevision: Version
  requestId: RequestId
  workspaceNumber: PublicNumber
}

export type NetworkProvisionResponse = {
  count: number
  numbers: Array<PublicNumber>
}

export type NetworkSpecifications = {
  baseRate: NonNegativeMicroUsd
  billingMode: 'plan' | 'payg'
  ip: {
    enabled: boolean
    id: string
    is_default: boolean
    traffic_surcharge: NonNegativeMicroUsd
    value: number
    version: Version
  }
  ips: Array<{
    enabled: boolean
    id: string
    is_default: boolean
    traffic_surcharge: NonNegativeMicroUsd
    value: number
    version: Version
  }>
  limits: {
    maxConcurrentIps: number
    maxSpeedMbps: number
  } | null
  revision: Uuid | null
  speed: {
    enabled: boolean
    id: string
    is_default: boolean
    traffic_surcharge: NonNegativeMicroUsd
    value: number
    version: Version
  }
  speeds: Array<{
    enabled: boolean
    id: string
    is_default: boolean
    traffic_surcharge: NonNegativeMicroUsd
    value: number
    version: Version
  }>
}

export type NetworkSpecificationsUpdateRequest = {
  billingMode: 'plan' | 'payg'
  ip: {
    id: string
    version: Version
  } | null
  rate: number
  requestId: Uuid
  revision: Uuid | null
  speed: {
    id: string
    version: Version
  } | null
}

export type NetworkSpecificationsUpdateResponse = {
  revision: Uuid
}

export type NetworkTrafficLimitRequest = {
  expectedLimitGb: number | null
  limitGb: number | null
}

export type NonNegativeMicroUsd = number

export type OkResponse = {
  ok: true
}

export type PositiveMicroUsd = number

export type PublicNumber = string

export type PurchaseTrafficPlanRequest = {
  discount?: {
    amount: number
    code: string
  }
  payFromBalance: boolean
  planNumber: PublicNumber
  planVersion: number
  price: number
  replaceInvoice?: {
    number: PublicNumber
    paymentPending: boolean
  }
  requestKey: RequestId
  termMonths: 1 | 3 | 12
}

export type PurchaseTrafficPlanResponse = {
  invoiceNumber: PublicNumber
  purchase: {
    allowanceBytes: number
    amount: NonNegativeMicroUsd
    cashAmount: NonNegativeMicroUsd
    created: TimestampMs
    discount: {
      amount: NonNegativeMicroUsd
      code: string
    } | null
    invoiceNumber: PublicNumber
    kind: 'plan_start' | 'plan_renewal' | 'plan_upgrade' | 'allowance_reset' | 'plan_change' | 'plan_extension'
    listPrice: NonNegativeMicroUsd
    maxConcurrentIps: number
    maxSpeedMbps: number
    netDue: NonNegativeMicroUsd
    networkLimit: number
    planName: string
    planNumber: PublicNumber
    planVersion: number
    resubscribed: boolean
    termMonths: 1 | 3 | 12
    termNumber: PublicNumber
    transactionNumber: PublicNumber | null
    unusedCreditAmount: NonNegativeMicroUsd
    windowNumber: PublicNumber | null
    workspaceNumber: PublicNumber | null
  } | null
  status: 'open' | 'paid' | 'void'
}

export type QuoteTrafficPlanUpgradeRequest = {
  discountCode?: string
  planNumber: PublicNumber
  planVersion: number
  requestKey: RequestId
  subscriptionVersion: number
  termMonths: 1 | 3 | 12
}

export type QuoteTrafficPlanUpgradeResponse = {
  allowanceBytes: number
  amount: NonNegativeMicroUsd
  created: TimestampMs
  discount: {
    amount: NonNegativeMicroUsd
    code: string
    kind: 'percent' | 'amount'
    periods: number | null
    value: number
  } | null
  expiresAt: TimestampMs
  listPrice: NonNegativeMicroUsd
  maxConcurrentIps: number
  maxSpeedMbps: number
  networkLimit: number
  number: PublicNumber
  planName: string
  planNumber: PublicNumber
  planVersion: number
  subscriptionVersion: number
  termMonths: 1 | 3 | 12
  termNumber: PublicNumber
  windowNumber: PublicNumber
  workspaceNumber: PublicNumber
}

export type RequestId = string

export type RevisionUuid = string

export type TimestampMs = number

export type UpdateAccountBudgetRequest = {
  amount: number | null
  pauseAtLimit: boolean
  version: number
}

export type Uuid = string

export type Version = number

export type WorkspaceCreateRequest = {
  color: 'gray' | 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'blue' | 'violet' | 'pink'
  connectionAddress: 'domain' | 'ip'
  monthlyBudget: number | null
  name: string
  requestId: RequestId
}

export type WorkspaceCreateResponse = {
  number: PublicNumber
}

export type WorkspaceDetailResponse = {
  workspace: CustomerWorkspace
}

export type WorkspaceListResponse = {
  limit: number
  workspaces: Array<CustomerWorkspace>
}

export type WorkspaceSubscriptionRevisionRequest = {
  revision: RevisionUuid
}

export type WorkspaceSubscriptionStatus = {
  enabled: boolean
  revision: RevisionUuid
}

export type WorkspaceSubscriptionUrl = {
  enabled: boolean
  revision: RevisionUuid
  url: string | null
}

export type WorkspaceUpdateRequest = {
  color: 'gray' | 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'blue' | 'violet' | 'pink'
  connectionAddress: 'domain' | 'ip'
  expectedColor: 'gray' | 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'blue' | 'violet' | 'pink'
  expectedConnectionAddress: 'domain' | 'ip'
  expectedName: string
  name: string
}

export type WorkspaceUsageNetworkPage = {
  hasNetworks: boolean
  networks: Array<{
    city: string
    code: string
    deploying: boolean
    display_status: string
    download_bytes: number
    name: string
    number: PublicNumber
    plan_pause: 'allowance_exhausted' | 'plan_ended_unpaid' | 'term_unavailable' | null
    upload_bytes: number
  }>
  page: number
  total: number
}

export type WorkspaceUsageOverview = {
  count: number
  country: {
    remainderBytes: string | null
    top: Array<{
      bytes: string
      code: string
      label: string
    }>
  }
  downloadBytes: string
  network: {
    remainderBytes: string | null
    top: Array<{
      bytes: string
      label: string
      number: PublicNumber
    }>
  }
  uploadBytes: string
}
