import { upstreamPath, sourcesPath, upstreamSourcesPath } from '../../app/navigation'
import type { AdminOverview } from '../../../shared/admin-overview'
import { Button } from '../../ui/Button'
import { StatusBadge } from '../../ui/StatusBadge'
import { HintTip } from '../../ui/HintTip'
import { targetUrl } from '../providers/provider-links'
import { money, rate, traffic } from '../providers/supply'
import { formatDate } from '../catalog/catalog-utils'
import { labels, parseOverview, parseExceptions, priority } from './distribution'
import { Metrics, OverviewCard, OverviewEmpty } from './OverviewCard'
import { useOverviewRead } from './use-overview-read'

const mitce = upstreamPath + '?view=mitce'
const attentionLinks = [
  { key: 'sourceFailures', label: '来源刷新失败', to: upstreamSourcesPath('status=error') },
  { key: 'expiringPlans', label: '24 小时内到期套餐', to: '/admin/users?expiry=plans-24h' },
] as const

type AuditLog = { id: string; action: string; actor_user_id: string | null; target_type: string; target_id: string | null; created_at: string }

export function DistributionSummary({ overview, revision }: { overview: AdminOverview | null | undefined; revision: number }) {
  const raw = useOverviewRead<unknown>('/api/admin/distribution/overview', revision, '分发汇总读取失败')
  const data = raw === undefined ? undefined : parseOverview(raw)
  const queueRaw = useOverviewRead<unknown>('/api/admin/distribution/exceptions', revision, '异常队列读取失败')
  const queue = queueRaw === undefined ? undefined : parseExceptions(queueRaw)
  const audit = useOverviewRead<{ logs: AuditLog[] }>('/api/admin/audit-logs?pageSize=5&view=overview', revision, '审计日志读取失败')
  const sources = data === undefined ? undefined : data?.remoteSources ?? null
  const attention = overview?.attentionItems
  const issues = attentionLinks.filter(({ key }) => (attention?.[key] ?? 0) > 0)
  const usage = data?.providerUsage
  const metric = (key: keyof AdminOverview['metrics']) => overview === undefined ? undefined : overview?.metrics[key] ?? null
  const value = (n: number | undefined) => data === undefined ? undefined : n?.toLocaleString('zh-CN') ?? null

  return <>
    <div className="overview-grid overview-resources">
      <OverviewCard title="用户" to="/admin/users">
        <Metrics entries={[['启用用户', metric('enabledUsers')], ['用户总数', metric('totalUsers')]]} />
      </OverviewCard>
      <OverviewCard title="套餐" to="/admin/plans">
        <Metrics entries={[['在售套餐', value(data?.onSalePlans)], ['有效实例', value(data?.activeInstances)],
          ['7 天内到期', metric('expiringPlans')]]} />
      </OverviewCard>
      <OverviewCard title="节点" to="/admin/nodes">
        <Metrics entries={[['启用节点', metric('enabledNodes')], ['节点总数', metric('totalNodes')],
          ['启用来源', metric('enabledSources')]]} />
      </OverviewCard>
      <OverviewCard title="流量用量" to={mitce + '&tab=pool'}>
        {usage ? <Metrics entries={[['Mitce 已用', traffic(usage.usedBytes)],
          ['已采样槽位', value(usage.measuredSlots)], ['采样槽位额度', usage.quotaBytes == null ? null : traffic(usage.quotaBytes)]]} />
          : <OverviewEmpty data={data} title="暂无 Mitce 用量快照" />}
        <ul className="overview-list">
          {usage && <li><span>最近采样</span><time>{formatDate(new Date(usage.latestCapturedAt).toISOString())}</time></li>}
          <li><span>普通订阅</span><StatusBadge tone="muted">暂无用量数据</StatusBadge></li>
        </ul>
      </OverviewCard>
    </div>
    <div className="overview-grid">
      <OverviewCard title="Mitce 供应" to={mitce}>
        {data && data.providerAccounts === 0 ? <OverviewEmpty data={data} title="暂无供应账户" /> :
          <Metrics entries={[['账户', value(data?.providerAccounts)], ['关联套餐', value(data?.providerPlans)],
            ['最近测试余额', data === undefined ? undefined : data?.balanceMinor == null ? null : money(data.balanceMinor)],
            ['资源池', value(data?.pools.total)],
            ['池填充率', data === undefined ? undefined : data?.pools.total ? rate(data.pools.fillRate) : null],
            ['空余槽位', value(data?.pools.freeSlots)]]} />}
      </OverviewCard>
      <OverviewCard title="远程订阅来源" to={sourcesPath}>
        {sources?.recent.length ? <>
          <Metrics entries={[['启用来源', sources.enabled], ['来源总数', sources.total]]} />
          <ul className="overview-list">{sources.recent.map(source => <li key={source.id}>
            <strong>{source.name}</strong>
            {source.lastAttemptAt && <time>{formatDate(source.lastAttemptAt)}</time>}
            <StatusBadge tone={!source.enabled || !source.lastAttemptAt ? 'muted' : source.failed ? 'danger' : 'success'}>
              {!source.enabled ? '已停用' : source.failed ? '刷新失败' : source.lastAttemptAt ? '正常' : '未拉取'}
            </StatusBadge>
          </li>)}</ul>
        </> : <OverviewEmpty data={sources} title="暂无远程订阅来源" />}
      </OverviewCard>
      <OverviewCard title="待处理异常" to={upstreamPath}>
        {queue?.length || issues.length ? <ul className="overview-list">
          {issues.map(({ key, label, to }) => <li key={key}>
            <strong>{label}</strong><StatusBadge tone="warning">{attention?.[key]}</StatusBadge>
            <Button as="link" variant="secondary" to={to}>查看</Button>
          </li>)}
          {queue?.slice(0, 8).map(({ type, severity, title, detail, target, actionLabel }) =>
            <li key={type + ':' + target.id}>
              <div className="sp-hint-row"><strong>{title}</strong>{detail && <HintTip text={detail} />}</div>
              <StatusBadge tone={priority(severity) >= 3 ? 'danger' : 'warning'}>{labels[type]}</StatusBadge>
              <Button as="link" variant="secondary" to={targetUrl(target)}>{actionLabel}</Button>
            </li>)}
        </ul> : <OverviewEmpty data={queue} title={overview === null ? '异常汇总暂不可用' : '暂无待处理异常'} />}
        {attention && attention.availability !== 'available' && <p className="overview-empty">部分异常数据暂不可用</p>}
      </OverviewCard>
      <OverviewCard title="最近活动" to="/admin/audit">
        {audit?.logs?.length ? <ul className="overview-list">{audit.logs.map(log => <li key={log.id}>
          <strong>{log.action}</strong>
          {log.target_id && <span className="overview-audit-target">{log.target_id}</span>}
          {log.actor_user_id && <span>{log.actor_user_id}</span>}<time>{formatDate(log.created_at)}</time>
        </li>)}</ul> : <OverviewEmpty data={audit} title="暂无审计记录" />}
      </OverviewCard>
    </div>
  </>
}
