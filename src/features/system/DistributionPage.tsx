import { adminContentTabs } from '../../app/navigation'
import { SettingsTabs } from '../../ui/SectionTabs'
import { SettingsPage } from '../../ui/patterns/SettingsPage'
import { DomainSettingsSection } from './domain-settings/DomainSettingsSection'


export function DistributionPage() {
  return (
    <SettingsPage title="运营管理" navigation={<SettingsTabs {...adminContentTabs} />} width="list" className="system-settings-page">
      <div className="content-stack">
        <DomainSettingsSection fixedKind="subscription" showRestriction={false} />
      </div>
    </SettingsPage>
  )
}
