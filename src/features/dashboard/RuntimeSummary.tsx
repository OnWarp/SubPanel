import { Link } from 'react-router-dom'
import { sourcesPath } from '../../app/navigation'
import type { AdminOverview, NotificationOverviewState } from '../../../shared/admin-overview'
import { normalizeRelease, type ReleaseInfo } from '../../../shared/release'
import { StatusBadge } from '../../ui/StatusBadge'
import { formatDate } from '../catalog/catalog-utils'
import type { SystemStatus } from '../system/api'
import { OverviewCard, OverviewEmpty } from './OverviewCard'
import { useOverviewRead } from './use-overview-read'

const buildRelease = normalizeRelease({
  APP_VERSION: typeof __APP_VERSION__ === 'undefined' ? undefined : __APP_VERSION__,
  APP_COMMIT: typeof __APP_COMMIT__ === 'undefined' ? undefined : __APP_COMMIT__,
  APP_DEPLOYED_AT: typeof __APP_DEPLOYED_AT__ === 'undefined' ? undefined : __APP_DEPLOYED_AT__,
})
const systemLabels = { sources: '节点来源', scheduler: '调度任务', database: '数据库', notifications: '通知投递' }
const systemLinks = { sources: sourcesPath, notifications: '/admin/notifications' }
const stateLabels = { normal: '正常', error: '异常', disabled: '未启用', no_data: '暂无数据', stale: '数据过期' }
const notificationLabels: Record<NotificationOverviewState, string> = {
  unconfigured: '未配置', awaiting_delivery: '已配置尚无投递', sent: '最近成功', failed: '存在失败', unavailable: '读取失败',
}

type ServiceHealth = {
  ok: boolean
  release?: ReleaseInfo
  cron: { status: 'idle' | 'success' | 'failed'; ranAt: string; finishedAt: string; sourceId?: string; errorCode?: string } | null
}

export function RuntimeSummary({ overview, revision }: { overview: AdminOverview | null | undefined; revision: number }) {
  const health = useOverviewRead<ServiceHealth>('/api/admin/operations/status', revision, '服务健康读取失败')
  const system = useOverviewRead<{ status: SystemStatus }>('/api/admin/system/status', revision, '存储状态读取失败')
  const release = health?.release ?? buildRelease

  return <div className="overview-grid">
    <OverviewCard title="运行状态" to="/admin/settings/registration">
      <ul className="overview-list">
        <li><strong>服务健康</strong>
          <span>{release.version} · {release.commit.slice(0, 8)}</span>
          <StatusBadge tone={health?.ok ? 'success' : health === undefined ? 'muted' : 'danger'}>
            {health ? health.ok ? '正常' : '异常' : health === null ? '读取失败' : '待采集'}
          </StatusBadge>
        </li>
        {overview?.systemStatuses?.map(item => <li key={item.id}>
          <strong>{item.id === 'sources' || item.id === 'notifications'
            ? <Link to={systemLinks[item.id]}>{systemLabels[item.id]}</Link> : systemLabels[item.id]}</strong>
          {(item.reason || item.sourceId || item.observedAt || item.startedAt || item.id === 'scheduler' && health?.cron?.errorCode) &&
            <span>{[item.reason, item.sourceId, item.startedAt && '开始 ' + formatDate(item.startedAt),
              item.observedAt && formatDate(item.observedAt), item.id === 'scheduler' && health?.cron?.errorCode].filter(Boolean).join(' · ')}</span>}
          <StatusBadge tone={item.readAvailability === 'unavailable' || item.state === 'error' ? 'danger'
            : item.state === 'normal' ? 'success' : item.state === 'stale' ? 'warning' : 'muted'}>
            {item.notificationState ? notificationLabels[item.notificationState]
              : item.readAvailability === 'unavailable' ? '读取失败' : stateLabels[item.state]}
          </StatusBadge>
        </li>)}
      </ul>
    </OverviewCard>
    <OverviewCard title="存储模块" to="/admin/settings/registration">
      {system?.status ? <ul className="overview-list">
        <li><strong>{system.status.databaseName}</strong><span>已应用迁移 {system.status.migrations.length} 条</span></li>
        {system.status.modules.map(module => <li key={module.module}>
          <strong>{module.label}</strong>
          <span>{module.schemaVersion != null ? '结构版本 ' + module.schemaVersion : '暂无版本记录'}
            {module.updatedAt && ' · ' + formatDate(module.updatedAt)}</span>
          <StatusBadge tone={module.backend === 'd1' ? 'success' : 'muted'}>{module.backend === 'd1' ? 'D1' : 'KV'}</StatusBadge>
        </li>)}
      </ul> : <OverviewEmpty data={system} title="暂无存储状态" />}
    </OverviewCard>
  </div>
}
