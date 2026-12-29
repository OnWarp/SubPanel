import { adminDomains } from '../../app/navigation'
import { SettingsPage } from '../../ui/patterns/SettingsPage'
import { ModuleTabs } from '../../ui/SectionTabs'
import { DomainSettingsSection } from './domain-settings/DomainSettingsSection'

const opsNav = adminDomains.find((domain) => domain.to === '/system/registration')?.section

export function DistributionPage() {
  return (
    <SettingsPage title="订阅分发" width="list" className="system-settings-page"
      navigation={opsNav ? <ModuleTabs {...opsNav} /> : undefined}>
      <div className="content-stack">
        <DomainSettingsSection fixedKind="subscription" showRestriction={false} />
      </div>
    </SettingsPage>
  )
}
