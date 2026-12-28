import { useEffect, useState } from 'react'
import { api } from '../../app/api'
import { Button } from '../../ui/Button'
import { StatusBadge } from '../../ui/StatusBadge'
import { HintTip } from '../../ui/HintTip'
import { targetUrl } from '../providers/provider-links'
import { labels, parseOverview, parseExceptions, priority, type Overview } from './distribution'

function useDistribution<T>(path: string, parse: (value: unknown) => T | null) {
  const [data, setData] = useState<T | null>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void api<unknown>('/api/admin/distribution/' + path, { signal })
      .then(parse).catch(() => null).then(result => { if (!signal.aborted) setData(result) })
    return () => controller.abort()
  }, [path, parse])
  return data
}

const amount = (minor: number | null) => minor === null ? '—' : '$' + (minor / 100).toFixed(2)

function Metrics({ data }: { data: Overview }) {
  const metrics = [
    ['在售套餐', data.onSalePlans], ['活跃实例', data.activeInstances],
    ['池填充率', data.pools.total ? data.pools.fillRate.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 2 }) : '—'],
    ['空槽', data.pools.freeSlots], ['余额', amount(data.balanceMinor)],
    ['本月成本', data.dataReady === false ? '—' : amount(data.monthCostMinor)], ['本月收入', amount(data.monthRevenueMinor)],
  ] as const
  return <dl className="admin-overview-metrics distribution-metrics">
    {metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>
}

export function DistributionSummary() {
  const data = useDistribution('overview', parseOverview)
  const queue = useDistribution('exceptions', parseExceptions)
  const counts = data?.exceptions ?? {}
  return <>
    <section>
      <h2 className="sp-hint-row">分发概览<HintTip text="池填充率为已占槽位占总槽位的比例，本月成本来自当月用量快照" /></h2>
      {data === undefined ? <p>正在读取分发数据</p> : data ? <>
        <Metrics data={data} />
        {data.dataReady === false && <div className="distribution-row">暂无供应账户，池与余额数据待接入后显示
          <Button as="link" to="/operations/providers">上游供应</Button>
        </div>}
      </> :
        <div className="distribution-row">暂无分发数据，可先检查供应账户
          <Button as="link" to="/operations/providers">上游供应</Button>
        </div>}
    </section>
    <section>
      <h2 className="sp-hint-row">待处理异常{queue && <StatusBadge tone={queue.length ? 'warning' : 'muted'}>{queue.length}</StatusBadge>}
        <HintTip text="子额度用量达到 85% 时提醒，提前 7 天提醒到期" /></h2>
      <div className="distribution-counts">
        {Object.entries(labels).map(([key, label]) => {
          const type = key as keyof typeof labels
          const count = counts[type] ?? queue?.filter(item => item.type === type).length
          return count ? <StatusBadge key={key} tone="muted">{label} {count}</StatusBadge> : null
        })}
      </div>
      {queue === undefined ? <p>正在读取异常</p> : queue === null ? <p>暂无异常数据，请稍后刷新</p> :
        !queue.length ? <p>暂无待处理异常</p> : <div className="distribution-queue">
          {queue.map(({ type, severity, title, detail, target, actionLabel }, index) =>
            <div className="distribution-row" key={index}>
              <StatusBadge tone={priority(severity) >= 3 ? 'danger' : priority(severity) === 2 ? 'warning' : 'info'}>{labels[type]}</StatusBadge>
              <div><strong>{title}</strong><p>{detail}</p></div>
              <Button as="link" to={targetUrl(target)}>{actionLabel}</Button>
            </div>)}
        </div>}
    </section>
  </>
}
