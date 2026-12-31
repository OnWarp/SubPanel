import { upstreamPath } from '../../app/navigation'

export const tabs = { account: '账户', pool: '供应池', slot: '槽位', template: '供应模板', usage: '用量与成本' }

export function providerSelection(params: URLSearchParams) {
  const key = params.get('tab')
  const valid = key && Object.hasOwn(tabs, key)
  return {
    tab: valid ? tabs[key as keyof typeof tabs] : tabs.account,
    focus: valid && ['account', 'pool', 'slot'].includes(key) ? params.get('focus') || undefined : undefined,
  }
}

export function targetUrl({ kind, id }: { kind: 'account' | 'pool' | 'slot' | 'user'; id: string }) {
  return kind === 'user' ? '/admin/users/' + encodeURIComponent(id)
    : upstreamPath + '?' + new URLSearchParams({ view: 'mitce', tab: kind, focus: id })
}
