import { useState } from 'react'
import { SubscriptionBatchJobs } from '../delivery/SubscriptionBatchJobs'
import { useLocation, useNavigate } from 'react-router-dom'
import { RedeemCodes } from '../plans/RedeemCodesPage'
import { RowActions } from '../../ui/RowActions'
import { ListPage } from '../../ui/patterns/ListPage'
import { InvitesPage } from './InvitesPage'
import { UsersPage } from './UsersPage'

export function UserManagementPage() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const [jobs, setJobs] = useState(false)
  const invite = pathname === '/invites'
  const trash = pathname === '/users/recycle-bin'
  const expiry = new URLSearchParams(search).get('expiry')
  const title = pathname === '/users' && (expiry === 'plans-7d' || expiry === 'plans-24h')
    ? '有套餐即将到期的用户' : invite ? '邀请' : trash ? '回收站' : '用户'
  if (pathname === '/users' && new URLSearchParams(search).get('panel') === 'codes') return <RedeemCodes />
  const actions = <RowActions label="用户管理操作" actions={[
    { label: '兑换码', onClick: () => navigate('/users?panel=codes') },
    { label: '批量任务', onClick: () => setJobs(true) },
    { label: '邀请用户', onClick: () => navigate('/invites') },
    { label: '回收站', onClick: () => navigate('/users/recycle-bin') },
    { label: '工单', onClick: () => navigate('/delivery/tickets') },
    ...(invite || trash ? [{ label: '返回用户', onClick: () => navigate('/users') }] : []),
  ]} />
  return (
    <ListPage title={title} actions={invite ? actions : undefined}>
      {invite ? <InvitesPage /> : <UsersPage key={pathname} view={trash ? 'trash' : 'active'} toolbarActions={actions} />}
      {jobs && <SubscriptionBatchJobs request={null} choosingPlan={false} plans={[]} platforms={{}}
        historyOpen onCloseHistory={() => setJobs(false)} onClear={() => undefined}
        onPreviewPlan={() => undefined} onChanged={() => undefined} />}
    </ListPage>
  )
}
