import { adminUserTabs } from '../../app/navigation'
import { SettingsTabs } from '../../ui/SectionTabs'
import { useState } from 'react'
import { SubscriptionBatchJobs } from '../delivery/SubscriptionBatchJobs'
import { Navigate, useLocation } from 'react-router-dom'
import { RowActions } from '../../ui/RowActions'
import { ListPage } from '../../ui/patterns/ListPage'
import { InvitesPage } from './InvitesPage'
import { UsersPage } from './UsersPage'

export function UserManagementPage() {
  const { pathname, search, hash } = useLocation()
  const [jobs, setJobs] = useState(false)
  const path = pathname.replace(/\/$/u, '').toLowerCase()
  const invite = path === '/admin/users/invites'
  const trash = path === '/admin/users/recycle-bin'
  const query = new URLSearchParams(search)
  const expiry = query.get('expiry')
  const title = path === '/admin/users' && (expiry === 'plans-7d' || expiry === 'plans-24h')
    ? '有套餐即将到期的用户' : invite ? '邀请' : trash ? '回收站' : '用户管理'
  if (path === '/admin/users' && query.get('panel') === 'codes') {
    query.delete('panel')
    return <Navigate replace to={{ pathname: '/admin/redeem-codes', search: query.toString(), hash }} />
  }
  const actions = <RowActions label="用户管理操作" actions={[
    { label: '批量任务', onClick: () => setJobs(true) },
  ]} />
  return (
    <ListPage title={title} navigation={<SettingsTabs {...adminUserTabs} />}>
      {invite ? <InvitesPage /> : <UsersPage key={pathname} view={trash ? 'trash' : 'active'} toolbarActions={actions} />}
      {jobs && <SubscriptionBatchJobs request={null} choosingPlan={false} plans={[]} platforms={{}}
        historyOpen onCloseHistory={() => setJobs(false)} onClear={() => undefined}
        onPreviewPlan={() => undefined} onChanged={() => undefined} />}
    </ListPage>
  )
}
