import { useRef, useState } from 'react'
import { Button } from '../../Button'
import { ConfirmDialog } from '../../ConfirmDialog'
import { Section } from '../../Section'
import { StatusBadge } from '../../StatusBadge'
import { DetailAttributes, DetailPage } from '../DetailPage'

export function DetailExample({ scenario }: { scenario?: string }) {
  const [open, setOpen] = useState(false)
  const [revoked, setRevoked] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const expired = scenario === 'expired'
  const title = 'Weekly-operations-notifications-for-the-entire-organization-and-all-external-collaborators'

  return <DetailPage title={title}
    back={<Button as="link" variant="secondary" to="/__examples/patterns/list">返回通知规则</Button>}
    status={<StatusBadge tone={expired || revoked ? 'muted' : 'success'}>{revoked ? '已撤销' : expired ? '已过期' : '生效中'}</StatusBadge>}>
    <Section title="规则属性">
      <DetailAttributes items={expired ? [] : [{ id: 'frequency', label: '频率', value: '每周' }]} />
    </Section>
    <div className="content-page-actions">
      <Button ref={trigger} variant="danger" aria-disabled={revoked || expired}
        onClick={() => { if (!revoked && !expired) setOpen(true) }}>撤销规则</Button>
    </div>
    <ConfirmDialog open={open} title="撤销通知规则" description="撤销后，这条规则将停止发送通知。"
      confirmLabel="确认撤销" danger returnFocusRef={trigger}
      onClose={() => setOpen(false)} onConfirm={() => { setRevoked(true); setOpen(false) }} />
  </DetailPage>
}
