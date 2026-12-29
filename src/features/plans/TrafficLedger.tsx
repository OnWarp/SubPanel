import { formatQuotaBytes, type TrafficLedgerData } from './traffic-model'

import { HintTip } from '../../ui/HintTip'

export function TrafficLedger({ quotaKind, quotaBytes, trafficGrants, compact = false }: TrafficLedgerData & { compact?: boolean }) {
  if (quotaKind !== 'finite' && quotaKind !== 'unlimited' && !trafficGrants?.length) return null
  return <div>
    <p>{compact ? '' : '额度记录 · '}总额度 {quotaBytes != null ? formatQuotaBytes(quotaBytes) : quotaKind === 'unlimited' ? '不限' : '无法核实'}</p>
    {compact ? <HintTip text="加额在套餐有效期内适用" /> : <p>加额在有效期内适用；用量统计暂未提供</p>}
    {!!trafficGrants?.length && <ul>{trafficGrants.map(grant => <li key={grant.id}>
      +{formatQuotaBytes(grant.bytes)} · {grant.effective ? '生效中' : grant.revokedAt !== null ? '已撤销' : '当前未生效'}
    </li>)}</ul>}
  </div>
}
