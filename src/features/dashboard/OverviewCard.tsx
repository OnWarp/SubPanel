import { ArrowUpRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '../../ui/Button'
import { SectionCard } from '../../ui/Section'
import { Skeleton } from '../../ui/LoadingState'

export function OverviewCard({ title, to, children }: {
  title: string; to: string; children: ReactNode
}) {
  return <SectionCard title={title} actions={<Button as="link" to={to} variant="secondary"
    aria-label={'查看' + title} className="overview-link">查看<ArrowUpRight size={14} aria-hidden="true" /></Button>}>
    {children}
  </SectionCard>
}

export function Metrics({ entries }: { entries: [string, ReactNode][] }) {
  return <dl className="overview-metrics">{entries.map(([label, value]) => <div key={label}>
    <dt>{label}</dt><dd>{value === undefined ? <Skeleton /> : value ?? '—'}</dd>
  </div>)}</dl>
}

export function OverviewEmpty({ data, title }: { data: unknown; title: string }) {
  if (data === undefined) return <div className="overview-empty" aria-busy="true" aria-label="加载中"><Skeleton /></div>
  return <p className="overview-empty">{data === null ? '暂不可用' : title}</p>
}
