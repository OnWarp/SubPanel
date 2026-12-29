import { sourcesAnchor, upstreamPath } from '../../app/navigation'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import type { AdminOverview } from '../../../shared/admin-overview'
import { api } from '../../app/api'
import { Button } from '../../ui/Button'
import { StatusBadge } from '../../ui/StatusBadge'
import { HintTip } from '../../ui/HintTip'
import { Skeleton } from '../../ui/LoadingState'
import { targetUrl } from '../providers/provider-links'
import { labels, parseOverview, parseExceptions, priority } from './distribution'

function useDistribution<T>(path: string, parse: (value: unknown) => T | null, revision: number) {
  const [data, setData] = useState<T | null>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void api<unknown>('/api/admin/distribution/' + path, { signal })
      .then(parse).catch(() => null).then(result => { if (!signal.aborted) setData(result) })
    return () => controller.abort()
  }, [path, parse, revision])
  return data
}

const attentionLinks = [
  { key: 'sourceFailures', label: '来源刷新失败', suffix: '个来源刷新失败', to: upstreamPath + '?status=error' + sourcesAnchor },
  { key: 'expiringPlans', label: '24 小时内到期套餐', suffix: '个套餐将在 24 小时内到期', to: '/users?expiry=plans-24h' },
] as const

export function DistributionSummary({ overview, revision }: { overview: AdminOverview | null | undefined; revision: number }) {
  const data = useDistribution('overview', parseOverview, revision)
  const queue = useDistribution('exceptions', parseExceptions, revision)
  const balance = data?.balanceMinor
  const fillRate = data?.pools.fillRate
  const metrics = [
    ['余额', data === undefined ? undefined : balance == null ? null : '$' + (balance / 100).toFixed(2), '/operations/providers'],
    ['在售套餐', data === undefined ? undefined : data?.onSalePlans ?? null, '/plans'],
    ['活跃用户', overview === undefined ? undefined : overview?.metrics.enabledUsers ?? null, '/users?status=enabled'],
    ['池填充率', data === undefined ? undefined : fillRate == null ? null
      : fillRate.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 2 }), '/operations/providers'],
  ] as const
  const attention = overview?.attentionItems
  const issues = attentionLinks.filter(({ key }) => (attention?.[key] ?? 0) > 0)
  const loading = queue === undefined || overview === undefined
  const unavailable = queue === null || overview === null || (attention != null && attention.availability !== 'available')

  return <>
    <nav className="admin-overview-metrics" aria-label="资源概览">
      {metrics.map(([label, value, to]) => <Link key={label} to={to}
        aria-label={value === undefined ? label : `${label} ${value ?? '—'}`}
        className="admin-overview-metric">
        <span>{label}</span>
        <strong>{value === undefined ? <Skeleton /> : value ?? '—'}</strong>
      </Link>)}
    </nav>
    <section aria-labelledby="overview-exceptions-title" aria-busy={loading}>
      <h2 id="overview-exceptions-title">待处理异常
        <HintTip text="池填充率为已占槽位占总槽位的比例。分发异常在子额度用量达到 85% 或距到期 7 天时提醒。" />
      </h2>
      {(Boolean(queue?.length) || issues.length > 0) && <ul className="distribution-queue">
        {queue?.map(({ type, severity, title, detail, target, actionLabel }, index) =>
          <li className="distribution-row" key={index}>
            <StatusBadge tone={priority(severity) >= 3 ? 'danger' : priority(severity) === 2 ? 'warning' : 'info'}>{labels[type]}</StatusBadge>
            <div className="sp-hint-row"><strong>{title}</strong>{detail && <HintTip text={detail} />}</div>
            <Button as="link" variant="secondary" to={targetUrl(target)}>{actionLabel}</Button>
          </li>)}
        {issues.map(({ key, suffix, to }) => <li className="distribution-row" key={key}>
          <strong>{attention?.[key]} {suffix}</strong>
          <Button as="link" variant="secondary" to={to}>查看</Button>
        </li>)}
      </ul>}
      {loading ? <p role="status">正在读取异常</p> : unavailable ? <p role="status">部分异常数据暂不可用</p>
        : !queue?.length && !issues.length && <p>暂无待处理异常</p>}
    </section>
  </>
}
