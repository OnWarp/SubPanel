import { ApiClientError } from '../../../app/api'
import { useEffect, useId, useState, type FormEvent } from 'react'
import { Dialog } from '../../../ui/Dialog'
import { FormSelect, Input } from '../../../ui/Controls'
import { FormField } from '../../../ui/FormField'
import { ApiClientError } from '../../../app/api'
import { useContractToast } from '../../layout-feedback/toast-contract-c1'
import './domain-feedback.css'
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
    try {
      if (!await onSave(candidate, item?.platform)) onClose()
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
        <FormField label="平台键" htmlFor={`${idPrefix}-key`} hint={fixedAuto ? '自动识别平台不可改键' : '拼在订阅链接末尾，改键后旧链接失效'}>
          <Input id={`${idPrefix}-key`} aria-invalid={!!errors.platform || undefined} aria-describedby={`${idPrefix}-key-error`} value={draft.platform} disabled={saving || fixedAuto} maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => update({ platform: event.currentTarget.value })} />
        </FormField>
        <p className="domain-field-error" id={`${idPrefix}-key-error`} aria-live="polite">{errors.platform}</p>
        <FormField label="显示名" htmlFor={`${idPrefix}-name`}>
          <Input id={`${idPrefix}-name`} aria-invalid={!!errors.displayName || undefined} aria-describedby={`${idPrefix}-name-error`} value={draft.displayName} disabled={saving} maxLength={64} autoComplete="off" onChange={(event) => update({ displayName: event.currentTarget.value })} />
        </FormField>
        <p className="domain-field-error" id={`${idPrefix}-name-error`} aria-live="polite">{errors.displayName}</p>
        <FormField label="渲染器" htmlFor={`${idPrefix}-renderer`}>
          {fixedAuto || draftIsAuto ? (
            <Input id={`${idPrefix}-renderer`} aria-invalid={!!errors.renderer || undefined} aria-describedby={`${idPrefix}-renderer-error`} value="自动识别" disabled readOnly />
          ) : (
            <FormSelect id={`${idPrefix}-renderer`} aria-invalid={!!errors.renderer || undefined} aria-describedby={`${idPrefix}-renderer-error`} value={draft.renderer} disabled={saving} onChange={(event) => update({ renderer: event.currentTarget.value })}>
              {PLATFORM_RENDERER_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </FormSelect>
          )}
        </FormField>
        <p className="domain-field-error" id={`${idPrefix}-renderer-error`} aria-live="polite">{errors.renderer}</p>
        <FormField label="展示">
          <Switch checked={draft.enabled} disabled={saving} ariaLabel="展示" onChange={(enabled) => update({ enabled })} />
        </FormField>
      </form>
    </Dialog>
  )
}

export function AddDomainDialog({ open, kind, onClose, onAdd }: {
  open: boolean
  kind: DomainKind
  onClose: () => void
  onAdd: (hostname: string, note: string) => Promise<void>
}) {
  const [hostname, setHostname] = useState('')
  const [note, setNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const idPrefix = `sys-domain-${kind}`
  const toast = useContractToast()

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
    const operation = `domain-add-${kind}`
    toast.start(operation, '添加域名中')
    try {
      await onAdd(hostname.trim(), note.trim())
      toast.succeed(operation, '域名已添加，待验证')
      onClose()
    } catch (cause) {
      const message = errorText(cause) || '添加域名失败'
      if (cause instanceof ApiClientError && (['INVALID_HOSTNAME', 'DOMAIN_EXISTS'].includes(cause.code) || (kind === 'panel' && [400, 409, 422].includes(cause.status)))) {
        setError(message)
        toast.dismiss(operation)
        document.getElementById(`${idPrefix}-hostname`)?.focus()
      } else {
        toast.fail(operation, message)
      }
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
          <Input id={`${idPrefix}-hostname`} value={hostname} placeholder="例如 panel.example.com" autoComplete="off" disabled={adding} aria-invalid={!!error || undefined} aria-describedby={`${idPrefix}-hostname-error`} onChange={(event) => { setError(''); setHostname(event.currentTarget.value) }} />
        </FormField>
        <p className="domain-field-error" id={`${idPrefix}-hostname-error`} aria-live="polite">{error}</p>
        <FormField label="备注" htmlFor={`${idPrefix}-note`} hint="选填，最多 200 个字符">
          <Input id={`${idPrefix}-note`} value={note} maxLength={200} autoComplete="off" disabled={adding} onChange={(event) => setNote(event.currentTarget.value)} />
        </FormField>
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
  const current = item && draft !== null ? draft : item?.note ?? ''

  useEffect(() => {
    setDraft(null)
  }, [item?.id])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!item || saving || busy) return
    if (current === item.note) {
      onClose()
      return
    }
    setSaving(true)
    try {
      if (!await onSave(item, current)) setDraft(null)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={item !== null} title="编辑域名备注" description={item ? `域名 ${item.hostname}` : undefined} size="m" appearance="content" busy={saving} dirty={item !== null && current !== item.note}
      onClose={() => { setDraft(null); onClose() }}
      footer={(cancel) => <>
        <button className="button secondary" type="button" disabled={saving} onClick={cancel}>取消</button>
        <button className="button primary" form={item ? `domain-note-${item.id}` : undefined} type="submit" disabled={saving || !item || current === item.note}>保存</button>
      </>}>
      {item ? (
        <form id={`domain-note-${item.id}`} className="form-stack" onSubmit={(event) => { submit(event).catch(() => undefined) }}>
          <FormField label="备注" htmlFor={`domain-note-input-${item.id}`} hint="可以清空">
            <Input id={`domain-note-input-${item.id}`} value={draft ?? item.note} maxLength={200} disabled={saving} onChange={(event) => setDraft(event.currentTarget.value)} />
          </FormField>
        </form>
      ) : null}
    </Dialog>
  )
}
