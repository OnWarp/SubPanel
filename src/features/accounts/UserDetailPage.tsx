import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { api, ApiClientError, type AdminUserDetail } from '../../app/api'
import { Button } from '../../ui/Button'
import { AssignPlanDialog } from '../plans/AssignPlanDialog'
import { DataTable } from '../../ui/DataTable'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { DetailPage } from '../../ui/patterns/DetailPage'
import { DetailTabs } from '../../ui/SectionTabs'
import { StatusPill } from '../../ui/StatusPill'
import { UserProfileSettings } from './UserProfileSettings'
import { SupplyPanel } from '../providers/SupplyPanel'
import { UserPlansPanel } from '../plans/UserPlansPanel'

type UserOperation = { id: string; action: string; createdAt: string }

function UserOperationLogs({ userId }: { userId: string }) {
  const [result, setResult] = useState<UserOperation[] | 'legacy' | 'error'>()
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void api<{ logs: UserOperation[] }>(`/api/admin/users/${encodeURIComponent(userId)}/subscription/summary`, {
      signal: controller.signal, cache: 'no-store',
    }).then(({ logs }) => {
      if (!controller.signal.aborted) setResult(logs)
    }).catch((cause) => {
      if (controller.signal.aborted) return
      setResult(cause instanceof ApiClientError && cause.status === 404 && cause.code === 'SUBSCRIPTION_NOT_FOUND' ? 'legacy' : 'error')
    })
    return () => controller.abort()
  }, [retry, userId])

  if (result === 'legacy') return <Link to="/admin/audit">审计日志</Link>
  if (result === 'error') return <ErrorState message="加载操作日志失败" onRetry={() => {
    setResult(undefined)
    setRetry(value => value + 1)
  }} />
  if (!result) return <LoadingState label="加载记录" />
  return <DataTable rows={result} rowKey={row => row.id} empty="暂无操作记录"
    columns={[
      { key: 'action', header: '操作', render: row => row.action },
      { key: 'createdAt', header: '时间', render: row => new Date(row.createdAt).toLocaleString() },
    ]} />
}

export function UserDetail({ id, embedded }: { id: string; embedded?: boolean }) {
  const [params] = useSearchParams()
  const [user, setUser] = useState<AdminUserDetail['user']>()
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [assigning, setAssigning] = useState(false)
  const [plansRevision, setPlansRevision] = useState(0)
  const tab = embedded ? null : params.get('tab')
  const base = `/admin/users/${encodeURIComponent(id)}`
  const tabs = [
    { to: `${base}?tab=subscription`, label: '套餐' },
    { to: `${base}?tab=profile`, label: '基本信息' },
    { to: `${base}?tab=logs`, label: '操作日志' },
  ]
  const activeTab = tabs[tab === 'profile' ? 1 : tab === 'logs' ? 2 : 0].to
  useEffect(() => {
    const controller = new AbortController()
    void api<AdminUserDetail>(`/api/admin/users/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setUser(result.user) })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [id, revision])
  return <DetailPage title={user?.email || user?.username || '用户详情'}
      back={!embedded && <Link to="/admin/users">← 返回用户管理</Link>}
      actions={user && <>
        <Link to={`/admin/activity?userId=${encodeURIComponent(user.id)}`}>操作记录</Link>
        <Button variant="primary" onClick={() => setAssigning(true)}>分配套餐</Button>
      </>}
      status={user && <StatusPill tone={user.enabled ? 'success' : 'neutral'}>{user.enabled ? '正常' : '已停用'}</StatusPill>}
      navigation={!embedded && <DetailTabs label="用户详情" tabs={tabs} activeTo={activeTab} />}>
    {error ? <ErrorState message="加载用户失败" onRetry={() => { setError(false); setRevision(value => value + 1) }} />
      : !user ? <LoadingState label="正在加载用户" /> : <>
        {tab !== 'profile' && tab !== 'logs' ? <>
          <UserPlansPanel userId={user.id} assignRevision={plansRevision} />
          <SupplyPanel key={plansRevision} accounts={[]} userId={user.id} onChanged={() => setPlansRevision(v => v + 1)} />
          {embedded && <>
            <details><summary>基本信息</summary><UserProfileSettings user={user} onSaved={setUser} /></details>
            <details><summary>操作日志</summary><UserOperationLogs userId={user.id} /></details>
          </>}
        </>
          : tab === 'logs' ? <UserOperationLogs userId={user.id} />
            : <UserProfileSettings user={user} onSaved={setUser} />}
        {assigning && <AssignPlanDialog targets={[{ id: user.id, label: user.username }]}
          onClose={() => setAssigning(false)} onAssigned={() => setPlansRevision(value => value + 1)} />}
      </>}
  </DetailPage>
}

export function UserDetailPage() {
  const { id = '' } = useParams()
  return <UserDetail key={id} id={id} />
}
