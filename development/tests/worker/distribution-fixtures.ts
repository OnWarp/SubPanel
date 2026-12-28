export function distributionTemplate(accountId: string, planId: string) {
  return {
    accountId, planId, name: 'Mock template', billingMode: 'plan', slotsPerPool: 2,
    slotTrafficBytes: 100 * 2 ** 30, slotDeviceLimit: 2,
    candidateRegions: ['us-lax', 'jp-tokyo', 'jp-osaka'], protocolId: 'protocol', speedOptionId: 'speed',
    ipOptionId: 'ips', poolBudgetCents: 500,
  }
}
