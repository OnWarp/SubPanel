import type { FormEventHandler, ReactNode } from 'react'
import { PageContainer } from '../PageContainer'
import { PageHeader } from '../PageHeader'
import { SettingsSection as BaseSettingsSection } from '../SettingsActionBar'

export function SettingsPage({ title, children }: { title: string; children: ReactNode }) {
  return <PageContainer width="form">
    <PageHeader title={title} />
    {children}
  </PageContainer>
}

// Settings section: PR 2's extraction (src/ui/SettingsActionBar.tsx) is the single
// section implementation — title, error/status feedback and retry live there.
// This patterns wrapper only adds the form mode used by form-based settings pages:
// fields go in a form, feedback sits after the fields, and the save area is passed
// in as `actions` (render it with PR 2's SettingsActionBar, as the pilot does).
// Non-form sections (e.g. user navigation) pass title/error/status/onRetry/children
// only and render their own SettingsActionBar rows inside.
export function SettingsSection({ title, error, status, onRetry, onSubmit, feedback, actions, children }: {
  title: string
  error?: string
  status?: string
  onRetry?: () => void
  onSubmit?: FormEventHandler<HTMLFormElement>
  feedback?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  const body = onSubmit
    ? <form className="sp-form-stack" onSubmit={onSubmit}>{children}{feedback}{actions}</form>
    : <>{children}{feedback}{actions}</>
  return <BaseSettingsSection title={title} error={error} status={status} onRetry={onRetry}>{body}</BaseSettingsSection>
}
