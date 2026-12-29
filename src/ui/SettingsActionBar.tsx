import type { ComponentPropsWithRef, ReactNode } from 'react'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { InlineMessage } from './InlineMessage'
import { Section } from './Section'
import './settings-action-bar.css'

export function SettingsSection({ title, error, status, onRetry, children }: {
  title?: string
  error?: string
  status?: string
  onRetry?: () => void
  children: ReactNode
}) {
  return <Section title={title}>
    {error && <InlineMessage tone="error">{error}</InlineMessage>}
    {status && <p role="status">{status}</p>}
    {onRetry && <SettingsActionBar><Button onClick={onRetry}>重试</Button></SettingsActionBar>}
    {children}
  </Section>
}

export function SettingsActionBar({ children, sticky = false, hidden }: { children: ReactNode; sticky?: boolean; hidden?: boolean }) {
  return <div hidden={hidden} className={sticky ? 'settings-action-bar settings-action-bar-sticky' : 'settings-action-bar'}>{children}</div>
}

type SettingsIconButtonProps = Omit<ComponentPropsWithRef<'button'>, 'className' | 'type'> & {
  'aria-label': string
}

export function SettingsIconButton(props: SettingsIconButtonProps) {
  return <button {...props} className="icon-button settings-icon-button" type="button" />
}

export function SettingsConfirmation({ open, title, description, cancelLabel, confirmLabel, onClose, onConfirm }: {
  open: boolean
  title: string
  description: string
  cancelLabel: string
  confirmLabel: string
  onClose: () => void
  onConfirm: () => void
}) {
  return <Dialog open={open} title={title} description={description} onClose={onClose}>
    <SettingsActionBar>
      <Button variant="primary" onClick={onClose} data-dialog-initial-focus="">{cancelLabel}</Button>
      <Button onClick={onConfirm}>{confirmLabel}</Button>
    </SettingsActionBar>
  </Dialog>
}
