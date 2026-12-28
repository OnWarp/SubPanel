export const grantFailureMessages = {
  no_stock: '该套餐暂时没有可用库存，请稍后再试',
  low_balance: '供应账户余额不足，请联系管理员',
  upstream_error: '供应服务暂时无法开通，请联系管理员',
  auto_provision_off: '该套餐尚未开启自动开通，请联系管理员',
  invalid_region: '所选地区不可用，请重新选择',
} as const

export type GrantReason = keyof typeof grantFailureMessages

export type GrantResult =
  | { instanceId: string; status: 'active' | 'provisioning'; region: string | null; message: string }
  | { instanceId: string | null; status: 'failed'; region: string | null; message: string; reasonCode: GrantReason }

export type DistributionProduct = {
  regions: string[]
  trafficGb: number | null
  deviceLimit: number | null
  durationDays: number | null
  priceMinor: number | null
  estimatedCostMinor: number
  marginMinor: number | null
}
