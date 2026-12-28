// Run with Node.js 22.18+: node development/scripts/probe-mitce.ts
import { createMitceClient, MITCE_API_BASE, MITCE_TIMEOUT_MS, MitceApiError } from '../../worker/providers/mitce/client.ts'
import type { MitceConditionalResult } from '../../worker/providers/mitce/client.ts'
import type { CatalogNetworkOption, GetTrafficPlanResponse } from '../../worker/providers/mitce/types.ts'

function freshData<T>(result: MitceConditionalResult<T>): T {
  if (result.notModified) throw new Error('Expected a fresh Mitce response')
  return result.data
}

function optionSummary({ value, traffic_surcharge }: CatalogNetworkOption) {
  return { value, traffic_surcharge }
}

function planSummary(plan: GetTrafficPlanResponse['plans'][number]) {
  const { name, allowanceBytes, maxConcurrentIps, maxSpeedMbps, networkLimit, monthlyPrice, quarterlyPrice, annualPrice } = plan
  return { name, allowanceBytes, maxConcurrentIps, maxSpeedMbps, networkLimit, monthlyPrice, quarterlyPrice, annualPrice }
}

async function checkWithoutKey() {
  console.error('缺少 MITCE_API_KEY。向 Mitce 仪表板发送一次无鉴权请求。')
  const response = await fetch(`${MITCE_API_BASE}/dashboard`, {
    credentials: 'omit',
    redirect: 'manual',
    signal: AbortSignal.timeout(MITCE_TIMEOUT_MS),
  })
  void response.body?.cancel().catch(() => undefined)
  if (response.status === 401) {
    console.log('Mitce 基址可达，仪表板返回 HTTP 401。')
    return
  }
  console.error(`Mitce 仪表板返回 HTTP ${response.status}，预期 HTTP 401。`)
  process.exitCode = 1
}

async function probe(apiKey: string) {
  const client = createMitceClient({ apiKey })
  const dashboard = freshData(await client.getDashboard())
  const catalog = freshData(await client.getCatalog())
  const { lowestRatePerGb } = await client.getPaygRate()
  const workspaces = await client.listWorkspaces()
  const billing = await client.getBillingOverview()
  const daily = await client.getDailyBilling()
  const announcements = await client.getAnnouncements()
  const regions = []
  for (const country of catalog.countries) {
    regions.push(...freshData(await client.getCountryRegions(country.code)).regions)
  }

  const protocols = new Set<string>()
  const speedOptions = new Map<string, ReturnType<typeof optionSummary>[]>()
  // The catalog endpoints accept up to 20 repeated regionId parameters per request.
  for (let start = 0; start < regions.length; start += 20) {
    const regionId = regions.slice(start, start + 20).map(region => region.id)
    const result = await client.getProtocols({ regionId })
    for (const item of result.protocols) protocols.add(item.protocol)
    const speeds = freshData(await client.getSpeedOptions({ regionId }))
    for (const region of speeds.regions) speedOptions.set(region.id, region.speedOptions.map(optionSummary))
  }

  const plans = new Map<string, ReturnType<typeof planSummary>>()
  const workspaceSummary = []
  for (const { number } of workspaces.workspaces) {
    const { workspace } = await client.getWorkspace(number)
    const overview = await client.getTrafficPlan(number)
    const status = await client.getTrafficPlanStatus(number)
    const subscription = await client.getSubscriptionStatus(number)
    const usage = await client.getUsageOverview(number)
    const networkUsage = await client.listNetworkUsage(number)
    const workspaceDaily = await client.getWorkspaceDailyBilling(number)
    for (const plan of overview.plans) plans.set(plan.number, planSummary(plan))
    workspaceSummary.push({
      billingMode: workspace.billing_mode,
      trafficPlanMode: status.mode,
      subscriptionEnabled: subscription.enabled,
      networkCount: workspace.network_count,
      usageNetworkCount: networkUsage.total,
      uploadBytes: usage.uploadBytes,
      downloadBytes: usage.downloadBytes,
      billingDays: workspaceDaily.days.length,
    })
  }

  // Emit only selected fields. Dashboard identity, workspace identifiers, and link payloads stay in memory.
  console.log(JSON.stringify({
    currencyUnit: 'micro-USD',
    balance: billing.balance,
    available: billing.available,
    lowestRatePerGb,
    workspaceCount: workspaces.workspaces.length,
    workspaceLimit: workspaces.limit,
    networkLimit: dashboard.user.networkLimit,
    billingDays: daily.days.length,
    announcementCount: announcements.announcements.length,
    protocols: [...protocols],
    ipOptions: catalog.ipOptions.map(optionSummary),
    regions: regions.map(({ id, code, city, baseRate, available }) => ({
      code, city, baseRate, available, speedOptions: speedOptions.get(id) ?? [],
    })),
    plans: [...plans.values()],
    workspaces: workspaceSummary,
  }, null, 2))
}

try {
  const apiKey = process.env.MITCE_API_KEY
  if (apiKey) await probe(apiKey)
  else await checkWithoutKey()
} catch (error) {
  if (error instanceof MitceApiError) {
    console.error(error.message)
    if (error.retryAfterSeconds !== undefined) console.error(`Retry-After: ${error.retryAfterSeconds} 秒`)
  } else {
    console.error('Mitce 探针失败，未能完成请求或读取摘要。')
  }
  process.exitCode = 1
}
