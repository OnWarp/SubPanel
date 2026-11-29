import { formatQuotaBytes, type TrafficLedgerData } from './traffic-model'

export function TrafficLedger({ quotaKind, quotaBytes, trafficGrants }: TrafficLedgerData) {
  if (quotaKind !== 'finite' && quotaKind !== 'unlimited' && !trafficGrants?.length) return null
  return <div>
    <p>额度记录 · 总额度 {quotaBytes != null ? formatQuotaBytes(quotaBytes) : quotaKind === 'unlimited' ? '不限' : '无法核实'}</p>
    <p>加额在该实例有效期内适用。实际用量、剩余额度和用尽断流暂未提供。</p>
    {!!trafficGrants?.length && <ul>{trafficGrants.map(grant => <li key={grant.id}>
      +{formatQuotaBytes(grant.bytes)} · {grant.effective ? '生效中' : grant.revokedAt !== null ? '已撤销' : '当前未生效'}
    </li>)}</ul>}
  </div>
}
