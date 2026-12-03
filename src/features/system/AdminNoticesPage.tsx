import { adminDomains } from '../../app/navigation'
import { ModuleTabs } from '../../ui/SectionTabs'
import { NoticesSection } from './NoticesSection'

const opsNav = adminDomains.find((domain) => domain.to === '/delivery/tickets')?.section

export function AdminNoticesPage() {
  return <NoticesSection navigation={opsNav && <ModuleTabs {...opsNav} />} />
}
