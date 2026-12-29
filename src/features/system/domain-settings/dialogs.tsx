import { ApiClientError } from '../../../app/api'
import { useEffect, useId, useState, type FormEvent } from 'react'
import { Dialog } from '../../../ui/Dialog'
import { FormSelect, Input } from '../../../ui/Controls'
import { FormField } from '../../../ui/FormField'
import { StatusMessage } from '../../../ui/StatusMessage'
import { Switch } from '../../../ui/Switch'
import {
  AUTO_PLATFORM,
  PLATFORM_RENDERER_OPTIONS,
  hasPlatformErrors,
  isAutoPlatform,
  validatePlatformDraft,
  type PlatformDraft,
  type PlatformDraftErrors,
  type PlatformSetting as PlatformItem,
} from '../platform-settings'
import { KIND_LABEL, type DomainItem, type DomainKind } from './types'
import { errorText } from './utils'

export function PlatformDialog({ open, item, platforms, onClose, onSave }: {
  open: boolean
  item: PlatformItem | null
  platforms: PlatformItem[]
  onClose: () => void
  onSave: (draft: PlatformDraft, originalKey?: string) => Promise<string | null>
}) {
  const idPrefix = useId()
  const fixedAuto = isAutoPlatform(item?.platform ?? '')
  const [draft, setDraft] = useState<PlatformDraft>(() => item
    ? { platform: item.platform, displayName: item.displayName, enabled: item.enabled, renderer: item.renderer }
    : { platform: '', displayName: '', enabled: true, renderer: PLATFORM_RENDERER_OPTIONS[0].value })
  const [errors, setErrors] = useState<PlatformDraftErrors>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const draftIsAuto = isAutoPlatform(draft.platform.trim())

  const update = (patch: Partial<PlatformDraft>) => {
    setDraft((current) => {
      const next = { ...current, ...patch }
      if (patch.platform !== undefined) {
        if (isAutoPlatform(next.platform.trim())) next.renderer = AUTO_PLATFORM
        else if (next.renderer === AUTO_PLATFORM) next.renderer = PLATFORM_RENDERER_OPTIONS[0].value
      }
      return next
    })
    setErrors({})
    setError('')
  }

  const dirty = open && (item
    ? draft.platform !== item.platform || draft.displayName !== item.displayName
      || draft.enabled !== item.enabled || draft.renderer !== item.renderer
    : draft.platform !== '' || draft.displayName !== '' || draft.renderer !== PLATFORM_RENDERER_OPTIONS[0].value || !draft.enabled)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    const candidate: PlatformDraft = {
      ...draft,
      platform: draft.platform.trim(),
      displayName: draft.displayName.trim(),
      renderer: draftIsAuto ? AUTO_PLATFORM : draft.renderer,
    }
    const nextErrors = validatePlatformDraft(candidate, platforms, item?.platform)
    setErrors(nextErrors)
    if (hasPlatformErrors(nextErrors)) return
    setSaving(true)
    setError('')
    try {
      const message = await onSave(candidate, item?.platform)
      if (message) setError(message)
      else onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={item ? '编辑平台' : '添加平台'}
      size="m"
      appearance="content"
      busy={saving}
      dirty={dirty}
      onClose={() => { if (!saving) onClose() }}
      footer={(cancel) => <>
        <button className="button secondary" type="button" disabled={saving} onClick={cancel}>取消</button>
        <button className="button primary" form={`${idPrefix}-form`} type="submit" disabled={saving}>{item ? '保存' : '添加'}</button>
      </>}
    >
      <form id={`${idPrefix}-form`} className="form-stack" onSubmit={(event) => { submit(event).catch(() => undefined) }}>
        <FormField label="平台键" htmlFor={`${idPrefix}-key`} error={errors.platform} hint={fixedAuto ? '自动识别平台不可改键' : '拼在订阅链接末尾，改键后旧链接失效'}>
          <Input id={`${idPrefix}-key`} value={draft.platform} disabled={saving || fixedAuto} maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => update({ platform: event.currentTarget.value })} />
        </FormField>
        <FormField label="显示名" htmlFor={`${idPrefix}-name`} error={errors.displayName}>
          <Input id={`${idPrefix}-name`} value={draft.displayName} disabled={saving} maxLength={64} autoComplete="off" onChange={(event) => update({ displayName: event.currentTarget.value })} />
        </FormField>
        <FormField label="渲染器" htmlFor={`${idPrefix}-renderer`} error={errors.renderer}>
          {fixedAuto || draftIsAuto ? (
            <Input id={`${idPrefix}-renderer`} value="自动识别" disabled readOnly />
          ) : (
            <FormSelect id={`${idPrefix}-renderer`} value={draft.renderer} disabled={saving} onChange={(event) => update({ renderer: event.currentTarget.value })}>
              {PLATFORM_RENDERER_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </FormSelect>
          )}
        </FormField>
        <FormField label="展示">
          <Switch checked={draft.enabled} disabled={saving} ariaLabel="展示" onChange={(enabled) => update({ enabled })} />
        </FormField>
        {error ? <StatusMessage tone="error">{error}</StatusMessage> : null}
      </form>
    </Dialog>
  )
}

export function AddDomainDialog({ siteError, open, kind, onClose, onAdd }: {
  open: boolean
  siteError?: (message: string) => void
  kind: DomainKind
  onClose: () => void
  onAdd: (hostname: string, note: string) => Promise<boolean>
}) {
  const [hostname, setHostname] = useState('')
  const [note, setNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const idPrefix = `sys-domain-${kind}`

  useEffect(() => {
    if (open) return
    setHostname('')
    setNote('')
    setError('')
  }, [open])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (adding || hostname.trim() === '') return
    setAdding(true)
    setError('')
    try {
      if (await onAdd(hostname.trim(), note.trim())) onClose()
    } catch (cause) {
      const message = errorText(cause) || '添加域名失败'
      if (siteError && !(cause instanceof ApiClientError && [400, 409, 422].includes(cause.status))) siteError(message)
      else setError(message)
    } finally {
      setAdding(false)
    }
  }

  return (
    <Dialog open={open} title="添加域名" description={`将添加到${KIND_LABEL[kind]}`} size="m" appearance="content" busy={adding} dirty={Boolean(hostname || note)} onClose={() => { if (!adding) onClose() }}
      footer={(cancel) => <>
        <button className="button secondary" type="button" onClick={cancel}>取消</button>
        <button className="button primary" form={`${idPrefix}-add`} type="submit" disabled={adding || hostname.trim() === ''}>添加</button>
      </>}>
      <form id={`${idPrefix}-add`} className="form-stack" onSubmit={(event) => { submit(event).catch(() => undefined) }}>
        <FormField label="域名" htmlFor={`${idPrefix}-hostname`}>
          <Input id={`${idPrefix}-hostname`} aria-invalid={siteError ? !!error : undefined} aria-describedby={siteError ? 'site-hostname-error' : undefined} value={hostname} placeholder="例如 panel.example.com" autoComplete="off" disabled={adding} onChange={(event) => { setHostname(event.currentTarget.value); setError('') }} />
          {siteError && <div id="site-hostname-error" role={error ? 'alert' : undefined} style={{height: '2lh', overflow: 'auto'}}>{error}</div>}
        </FormField>
        <FormField label="备注" htmlFor={`${idPrefix}-note`} hint="选填，最多 200 个字符">
          <Input id={`${idPrefix}-note`} value={note} maxLength={200} autoComplete="off" disabled={adding} onChange={(event) => setNote(event.currentTarget.value)} />
        </FormField>
        {!siteError && error ? <StatusMessage tone="error">{error}</StatusMessage> : null}
      </form>
    </Dialog>
  )
}

export function NoteDialog({ item, busy, onClose, onSave }: {
  item: DomainItem | null
  busy: boolean
  onClose: () => void
  onSave: (item: DomainItem, note: string) => Promise<string | null>
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const current = item && draft !== null ? draft : item?.note ?? ''

  useEffect(() => {
    setDraft(null)
    setError('')
  }, [item?.id])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!item || saving || busy) return
    if (current === item.note) {
      onClose()
      return
    }
    setSaving(true)
    setError('')
    try {
      const message = await onSave(item, current)
      if (message) setError(message)
      else setDraft(null)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={item !== null} title="编辑域名备注" description={item ? `域名 ${item.hostname}` : undefined} size="m" appearance="content" busy={saving} dirty={item !== null && current !== item.note}
      onClose={() => { setDraft(null); onClose() }}
      footer={(cancel) => <>
        <button className="button secondary" type="button" disabled={saving} onClick={cancel}>取消</button>
        <button className="button primary" form={item ? `domain-note-${item.id}` : undefined} type="submit" disabled={saving || !item || current === item.note}>保存备注</button>
      </>}>
      {item ? (
        <form id={`domain-note-${item.id}`} className="form-stack" onSubmit={(event) => { submit(event).catch(() => undefined) }}>
          <FormField label="备注" htmlFor={`domain-note-input-${item.id}`} hint="可以清空">
            <Input id={`domain-note-input-${item.id}`} value={draft ?? item.note} maxLength={200} disabled={saving} onChange={(event) => setDraft(event.currentTarget.value)} />
          </FormField>
          {error ? <StatusMessage tone="error">{error}</StatusMessage> : null}
        </form>
      ) : null}
    </Dialog>
  )
}
