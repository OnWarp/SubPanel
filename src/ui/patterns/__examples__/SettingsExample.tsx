import { useEffect, useRef, useState } from 'react'
import { Button } from '../../Button'
import { Input } from '../../Controls'
import { FormField, FormGroup } from '../../FormField'
import { SettingsActionBar } from '../../SettingsActionBar'
import { InlineMessage } from '../../InlineMessage'
import { SettingsPage, SettingsSection } from '../SettingsPage'

export function SettingsExample({ scenario }: { scenario?: string }) {
  const [saved, setSaved] = useState('运维团队')
  const [draft, setDraft] = useState(saved)
  const [address, setAddress] = useState('ops@example.test')
  const [savedAddress, setSavedAddress] = useState(address)
  const [result, setResult] = useState<'idle' | 'saving' | 'error' | 'conflict' | 'saved'>('idle')
  const [simulateFailure, setSimulateFailure] = useState(scenario === 'error' || scenario === 'conflict')
  const feedbackRef = useRef<HTMLDivElement>(null)
  const addressRef = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const readOnly = scenario === 'readonly'
  const dirty = draft !== saved || address !== savedAddress

  useEffect(() => {
    if (result === 'error' || result === 'conflict' || result === 'saved') feedbackRef.current?.focus()
  }, [result])

  async function save() {
    if (!dirty || readOnly || saving.current || result === 'conflict') return
    saving.current = true
    setResult('saving')
    await new Promise(resolve => window.setTimeout(resolve, 500))
    saving.current = false
    if (simulateFailure) {
      setSimulateFailure(false)
      setResult(scenario === 'conflict' ? 'conflict' : 'error')
      return
    }
    setSaved(draft)
    setSavedAddress(address)
    setResult('saved')
  }

  return <SettingsPage title="通知设置">
    <SettingsSection title="邮件通知" onSubmit={event => { event.preventDefault(); void save() }}
      feedback={(readOnly || result !== 'idle') && <div ref={feedbackRef} tabIndex={-1}>
        {readOnly && <p className="sp-form-hint">你只有查看权限</p>}
        {result === 'saving' && <p role="status">正在保存设置</p>}
        {result === 'error' && <InlineMessage tone="error">保存失败，请重试</InlineMessage>}
        {result === 'conflict' && <>
          <InlineMessage tone="warning">其他人已更新设置，当前收件地址为 team@example.test。你的草稿已保留。</InlineMessage>
          <Button onClick={() => { setSavedAddress('team@example.test'); setResult('idle'); addressRef.current?.focus() }}>保留草稿并继续编辑</Button>
        </>}
        {result === 'saved' && <InlineMessage tone="success">设置已保存</InlineMessage>}
      </div>}
      actions={<SettingsActionBar><Button variant="primary" size="page" type="submit" loading={result === 'saving'}
        disabled={readOnly || !dirty || result === 'conflict'}>{result === 'error' ? '重试保存' : '保存设置'}</Button></SettingsActionBar>}>
      <FormGroup title="发件人">
        <FormField label="显示名称">{control => <Input {...control} required value={draft} readOnly={readOnly}
          disabled={result === 'saving'} onChange={event => setDraft(event.currentTarget.value)} />}</FormField>
      </FormGroup>
      <FormGroup title="收件人">
        <FormField label="收件地址" hint="接收通知的邮箱地址">{control => <Input {...control} ref={addressRef} required type="email" value={address}
          readOnly={readOnly} disabled={result === 'saving'} onChange={event => setAddress(event.currentTarget.value)} />}</FormField>
      </FormGroup>
    </SettingsSection>
  </SettingsPage>
}
