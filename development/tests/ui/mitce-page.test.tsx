import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { AccountCard } from '../../../src/features/providers/ProviderAccountsPage'
import type { ProviderAccount } from '../../../shared/provider-accounts'

vi.mock('../../../src/features/layout-feedback/toast-contract-c1', () => ({ useContractToast: () => ({}) }))
vi.mock('../../../src/features/providers/supply', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/features/providers/supply')>(),
  useSupply: (path: string) => {
    if (path.endsWith('/workspaces')) return { data: { workspaces: [
      { number: '1', name: '主工作区', billing_mode: 'plan' }, { number: '2', name: '已删除', deleted: true },
    ] } }
    if (path.endsWith('/traffic-plans')) return { data: { plans: [], workspaces: [
      { number: '1', planName: '月度套餐', usedBytes: 0, allowanceBytes: 2 ** 30 },
    ] } }
    return {}
  },
}))

function render(status: ProviderAccount['status'], balanceMicroUsd: number | null) {
  const account = { id: 'a', name: '账户', status, balanceMicroUsd, apiKeyConfigured: true,
    apiKeyMasked: '••••abcd', autoProvisionEnabled: false, lastTestedAt: null, lastTestMessage: null,
    workspaceCount: null, createdAt: '' }
  return renderToStaticMarkup(<AccountCard active account={account} onChange={() => {}} />)
}

it('shows actual workspace usage and a balance warning while keeping credentials in settings', () => {
  const html = render('connected', 0)
  for (const text of ['主工作区', '月度套餐', '0.00 MiB / 1.00 GiB', '余额不足', '预览 账户 的节点', '连接设置']) expect(html).toContain(text)
  for (const text of ['已删除', 'abcd', 'role="switch"', '>测试连接<']) expect(html).not.toContain(text)
})

it.each(['untested', 'failed'] as const)('guides %s accounts to settings without showing plans', status => {
  const html = render(status, null)
  expect(html).toContain(status === 'failed' ? '连接失败' : '未连接')
  expect(html).toContain('连接设置')
  expect(html).not.toContain('月度套餐')
  expect(html).not.toContain('余额不足')
})
