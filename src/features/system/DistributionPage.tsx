import { SettingsPage } from '../../ui/patterns/SettingsPage'
import { DomainSettingsSection } from './domain-settings/DomainSettingsSection'


export function DistributionPage() {
  return (
    <SettingsPage title="订阅分发" width="list" className="system-settings-page">
      <div className="content-stack">
        <DomainSettingsSection fixedKind="subscription" showRestriction={false} />
      </div>
    </SettingsPage>
  )
}
