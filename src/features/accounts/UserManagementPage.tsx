import { useState } from 'react'
import { SubscriptionBatchJobs } from '../delivery/SubscriptionBatchJobs'
import { Button } from '../../ui/Button'
import { UserPlus } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { adminDomains } from '../../app/navigation'
import { ListPage } from '../../ui/patterns/ListPage'
import { ModuleTabs } from '../../ui/SectionTabs'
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
  const section = adminDomains.find((domain) => domain.to === '/users')?.section
  const actions = <>
    <Button onClick={() => setJobs(true)}>批量任务</Button>
    <Button variant="primary" size="page" onClick={() => navigate(`/invites${search}`)}>
      <UserPlus aria-hidden="true" size={18} />
      邀请用户
    </Button>
  </>
  return (
    <ListPage title={title} header={{ showDescription: title === '用户', description: '账户与套餐分配' }} navigation={section && <ModuleTabs {...section} />}
      actions={invite ? actions : undefined}>
      {invite ? <InvitesPage /> : <UsersPage key={pathname} view={trash ? 'trash' : 'active'} toolbarActions={actions} />}
      {jobs && <SubscriptionBatchJobs request={null} choosingPlan={false} plans={[]} platforms={{}}
        historyOpen onCloseHistory={() => setJobs(false)} onClear={() => undefined}
        onPreviewPlan={() => undefined} onChanged={() => undefined} />}
    </ListPage>
  )
}
