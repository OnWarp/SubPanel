import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router-dom'
import { BRAND_ASSET_FIELDS, BRAND_IMAGE_KINDS, type PublicSiteConfig } from '../../../shared/site-brand'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { FileInput, Input, Textarea } from '../../ui/Controls'
import { Switch } from '../../ui/Switch'
import { ErrorState } from '../../ui/ErrorState'
import { AdvancedFields, FormField } from '../../ui/FormField'
import { LoadingState } from '../../ui/LoadingState'
import { Section } from '../../ui/Section'
import './settings-feedback.css'
import { useToast } from '../../ui/Toast'
import { SettingsActionBar } from '../../ui/SettingsActionBar'
import './site-settings.css'

const settingsUrl = '/api/admin/site/settings'
const pagePath = '/admin/settings/site'

const basicFields = [
  ['siteName', '站点名称', 'text'],
  ['siteDescription', '描述', 'textarea'],
] as const

const advancedTextFields = [
  ['supportUrl', '客服链接', 'url'],
  ['contactEmail', '联系邮箱', 'email'],
  ['footerText', '页脚信息', 'textarea'],
] as const

const assetLabels = ['Logo', '深色 Logo', 'Favicon']
type AssetField = (typeof BRAND_ASSET_FIELDS)[number]
type Values = Pick<PublicSiteConfig,
  (typeof basicFields)[number][0] | (typeof advancedTextFields)[number][0] | 'accentColor' | 'indexingEnabled' | 'maintenanceEnabled' | 'maintenanceMessage'
> & Record<AssetField, string | null>
type Settings = Values & { version: number }
type DraftFile = { file: File; url: string }
type DraftFiles = Partial<Record<AssetField, DraftFile>>

const fields = {
  main: [...basicFields.map(([key]) => key), 'logoAssetId', 'faviconAssetId', 'accentColor', 'maintenanceEnabled', 'maintenanceMessage'],
  advanced: [...advancedTextFields.map(([key]) => key), 'logoDarkAssetId', 'indexingEnabled'],
} satisfies Record<string, (keyof Values)[]>

function assetUrl(id: string | null) {
  return id ? `/api/public/site/assets/${id.slice(4)}` : '/logo.png'
}

function SitePreview({ draft, files }: { draft: Settings; files: DraftFiles }) {
  const logo = files.logoAssetId?.url ?? assetUrl(draft.logoAssetId)
  const name = draft.siteName.trim() || 'SubPanel'
  return <aside className="site-settings-preview" aria-label="草稿预览">
    <Section title="登录页预览">
      <div className="site-preview-login">
        <div className="brand"><img width={32} height={32} loading="lazy" className="brand-mark" src={logo} alt="" /><strong translate="no">{name}</strong></div>
        {draft.siteDescription && <p>{draft.siteDescription}</p>}
        <Button variant="primary" tabIndex={-1} aria-disabled="true" style={/^#[0-9a-f]{6}$/iu.test(draft.accentColor) ? { backgroundColor: draft.accentColor } : undefined}>登录</Button>
        {draft.footerText && <p>{draft.footerText}</p>}
      </div>
    </Section>
  </aside>
}

export function SiteSettingsSection() {
  const [saved, setSaved] = useState<Settings | null>(null)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [files, setFiles] = useState<DraftFiles>({})
  const fileUrls = useRef<DraftFiles>({})
  const [error, setError] = useState('')
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null)
  const [confirmMaintenance, setConfirmMaintenance] = useState(false)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const toast = useToast()

  const changed = (key: keyof Values) => draft?.[key] !== saved?.[key]
    || (BRAND_ASSET_FIELDS.some((field) => field === key) && Boolean(files[key as AssetField]))
  const dirty = Object.values(fields).flat().some(changed)
  const blocker = useBlocker(({ nextLocation }) => (dirty || busy) && nextLocation.pathname !== pagePath)
  useBeforeUnload((event) => {
    if (!dirty && !busy) return
    event.preventDefault()
    event.returnValue = true
  })

  async function load(baseline?: Settings) {
    try {
      const { settings } = await api<{ settings: Settings }>(settingsUrl, { cache: 'no-store' })
      setDraft((current) => {
        if (!current || !baseline) return settings
        const differences = Object.values(fields).flat().filter((field) => current[field] !== baseline[field])
        return { ...settings, ...Object.fromEntries(differences.map((field) => [field, current[field]])) }
      })
      setSaved(settings)
      setError('')
      setConflict(false)
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : '加载站点设置失败')
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void api<{ settings: Settings }>(settingsUrl, { signal: controller.signal, cache: 'no-store' }).then(({ settings }) => {
      if (controller.signal.aborted) return
      setSaved(settings)
      setDraft(settings)
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof ApiClientError ? cause.message : '加载站点设置失败')
    })
    return () => controller.abort()
  }, [])

  useEffect(() => () => {
    for (const { url } of Object.values(fileUrls.current)) URL.revokeObjectURL(url)
  }, [])

  function update<K extends keyof Values>(field: K, value: Values[K]) {
    setFieldError((current) => current?.field === field ? null : current)
    setDraft((current) => current && { ...current, [field]: value })
  }

  function updateFile(field: AssetField, file?: File) {
    const previous = fileUrls.current[field]
    if (previous) URL.revokeObjectURL(previous.url)
    const next = { ...fileUrls.current }
    if (file) next[field] = { file, url: URL.createObjectURL(file) }
    else delete next[field]
    fileUrls.current = next
    setFiles(next)
    setFieldError((current) => current?.field === field ? null : current)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (changed('maintenanceEnabled') && draft?.maintenanceEnabled) {
      setConfirmMaintenance(true)
    } else {
      void save()
    }
  }

  async function save(confirmed = false) {
    if (!draft || !saved || busy) return
    const keys = Object.values(fields).flat().filter(changed)
    if (!keys.length) return
    setBusy(true)
    setError('')
    setFieldError(null)
    const total = BRAND_ASSET_FIELDS.filter(field => files[field]).length
    const operation = total ? crypto.randomUUID() : null
    let completed = 0
    if (operation) toast.start(operation, `正在上传 0/${total}`)
    let uploading: AssetField | undefined
    try {
      const patch: Record<string, unknown> = {}
      for (const key of keys) patch[key] = draft[key]
      if (confirmed) patch.confirmMaintenance = true
      for (const [index, field] of BRAND_ASSET_FIELDS.entries()) {
        const image = files[field]
        if (!image) continue
        uploading = field
        const { asset } = await api<{ asset: { id: string } }>(`/api/admin/site/assets?kind=${BRAND_IMAGE_KINDS[index]}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: image.file,
        })
        patch[field] = asset.id
        if (operation) toast.update(operation, `正在上传 ${++completed}/${total}`)
      }
      uploading = undefined
      if (operation) toast.update(operation, '正在保存站点设置')
      const { settings } = await api<{ settings: Settings }>(settingsUrl, {
        method: 'PATCH',
        headers: { 'If-Match': `"${saved.version}"` },
        body: jsonBody(patch),
      })
      setDraft(settings)
      setSaved(settings)
      BRAND_ASSET_FIELDS.forEach((field) => updateFile(field))
      if (operation) toast.succeed(operation, '站点设置已保存')
      else toast.notify('站点设置已保存')
      window.dispatchEvent(new Event('site-settings-saved'))
    } catch (cause) {
      const message = cause instanceof ApiClientError ? cause.message : '保存站点设置失败'
      const details = cause instanceof ApiClientError ? cause.details : null
      const detailField = details && typeof details === 'object' && 'field' in details ? details.field : null
      if (operation) toast.fail(operation, message)
      const field = uploading ?? detailField
      if (typeof field === 'string') {
        setFieldError({ field, message })
        requestAnimationFrame(() => {
          const control = document.getElementById(`site-field-${field}`)
          const target = control?.hidden ? control.parentElement?.querySelector('button') : control
          target?.focus()
        })
      } else {
        if (cause instanceof ApiClientError && [409, 412].includes(cause.status)) setError(message)
        else if (!operation) toast.notifyError(message)
      }
      setConflict(cause instanceof ApiClientError && (cause.status === 409 || cause.status === 412))
    } finally {
      setBusy(false)
    }
  }

  const errorFor = (field: string) => fieldError?.field === field ? fieldError.message : undefined

  const assetField = (field: AssetField) => {
    const index = BRAND_ASSET_FIELDS.indexOf(field)
    const label = assetLabels[index]
    return <FormField key={field} label={label} htmlFor={`site-field-${field}`} error={errorFor(field)}>
      {(control) => <div>
        <FileInput {...control} aria-label={`选择${label}`} accept={field === 'faviconAssetId' ? '.png,.jpg,.jpeg,.webp,.ico' : '.png,.jpg,.jpeg,.webp'} onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file) updateFile(field, file)
          event.currentTarget.value = ''
        }} />
        {files[field] && <span className="site-settings-filename">{files[field].file.name}</span>}
        {(draft?.[field] || files[field]) && <Button type="button" variant="secondary" onClick={() => {
          updateFile(field)
          update(field, null)
        }}>移除{label}</Button>}
      </div>}
    </FormField>
  }

  return <>
    {error && <ErrorState message={error} onRetry={!draft ? () => { void load() } : undefined} />}
    {conflict && <Button onClick={() => { void load(saved ?? undefined) }}>载入最新版本并保留草稿</Button>}
    {!draft && !error && <LoadingState label="正在加载站点设置" />}
    {draft && <form className="site-settings-form" noValidate onSubmit={submit}>
      <div className="site-settings-grid">
        <div className="site-settings-sections">
          <Section title="站点信息">
            <fieldset className="site-settings-fields" disabled={busy}>
              {basicFields.map(([field, label, type]) =>
                <FormField key={field} label={label} htmlFor={`site-field-${field}`} error={errorFor(field)}>
                  {(control) => type === 'textarea'
                    ? <Textarea {...control} rows={3} value={draft[field]} onChange={(event) => update(field, event.currentTarget.value)} />
                    : <Input {...control} type={type} required={field === 'siteName'} value={draft[field]} onChange={(event) => update(field, event.currentTarget.value)} />}
                </FormField>)}
              {(['logoAssetId', 'faviconAssetId'] as const).map((field) => assetField(field))}
              <FormField label="品牌强调色" htmlFor="site-field-accentColor" error={errorFor('accentColor')}>
                {(control) => <Input {...control} placeholder="#336699" value={draft.accentColor} onChange={(event) => update('accentColor', event.currentTarget.value)} />}
              </FormField>
              <FormField label="维护模式" error={errorFor('maintenanceEnabled')}>
                <Switch ariaLabel="维护模式" checked={draft.maintenanceEnabled} onChange={(checked) => update('maintenanceEnabled', checked)} />
              </FormField>
              {draft.maintenanceEnabled ? <FormField label="维护提示" htmlFor="site-field-maintenanceMessage" error={errorFor('maintenanceMessage')}>
                {(control) => <Textarea {...control} value={draft.maintenanceMessage} onChange={(event) => update('maintenanceMessage', event.currentTarget.value)} />}
              </FormField> : null}
              <AdvancedFields label="更多设置">
                {advancedTextFields.map(([field, label, type]) =>
                  <FormField key={field} label={label} htmlFor={`site-field-${field}`} error={errorFor(field)}>
                    {(control) => type === 'textarea'
                      ? <Textarea {...control} rows={3} value={draft[field]} onChange={(event) => update(field, event.currentTarget.value)} />
                      : <Input {...control} type={type} value={draft[field]} onChange={(event) => update(field, event.currentTarget.value)} />}
                  </FormField>)}
                {assetField('logoDarkAssetId')}
                <FormField label="搜索引擎索引" error={errorFor('indexingEnabled')}>
                  <Switch ariaLabel="搜索引擎索引" checked={draft.indexingEnabled} onChange={(checked) => update('indexingEnabled', checked)} />
                </FormField>
              </AdvancedFields>
            </fieldset>
          </Section>
        </div>
        <SitePreview draft={draft} files={files} />
      </div>
      <SettingsActionBar sticky>
        <Button type="submit" variant="primary" disabled={busy || conflict || !dirty}>保存</Button>
      </SettingsActionBar>
    </form>}
    <ConfirmDialog open={confirmMaintenance} title="开启维护模式"
      description="用户端暂时不可用，订阅下载与管理员入口不受影响"
      confirmLabel="开启维护模式" danger onClose={() => setConfirmMaintenance(false)}
      onConfirm={() => { setConfirmMaintenance(false); void save(true) }} />
    <ConfirmDialog open={blocker.state === 'blocked'} title="离开站点设置？" description="未保存的站点设置将丢失"
      confirmLabel="放弃修改并离开" danger confirmDisabled={busy}
      onClose={() => blocker.reset?.()} onConfirm={() => blocker.proceed?.()} />
  </>
}
