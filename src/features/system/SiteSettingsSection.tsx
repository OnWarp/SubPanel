import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useBeforeUnload, useBlocker, useLocation } from 'react-router-dom'
import { BRAND_ASSET_FIELDS, BRAND_IMAGE_KINDS, SITE_LOCALES, SITE_LOCALE_LABELS, type PublicSiteConfig } from '../../../shared/site-brand'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Checkbox, FileInput, FormSelect, Input, Textarea } from '../../ui/Controls'
import { ErrorState } from '../../ui/ErrorState'
import { FormActions, FormField } from '../../ui/FormField'
import { LoadingState } from '../../ui/LoadingState'
import { Section } from '../../ui/Section'
import { DetailTabs } from '../../ui/SectionTabs'
import { useToast } from '../../ui/Toast'
import { DomainSettingsSection } from './domain-settings/DomainSettingsSection'
import './site-settings.css'

const settingsUrl = '/api/admin/site/settings'
const pagePath = '/system/site'
const tabs = [
  { id: 'basic', label: '基本信息' },
  { id: 'domains', label: '域名管理' },
  { id: 'brand', label: '品牌外观' },
  { id: 'advanced', label: '高级设置' },
] as const

const basicFields = [
  ['siteName', '站点名称', 'text'],
  ['siteShortName', '简称', 'text'],
  ['siteDescription', '描述', 'textarea'],
  ['supportUrl', '客服链接', 'url'],
  ['contactEmail', '联系邮箱', 'email'],
  ['footerText', '页脚信息', 'textarea'],
] as const

const assetLabels = ['Logo', '深色 Logo', 'Favicon']
type AssetField = (typeof BRAND_ASSET_FIELDS)[number]
type Values = Pick<PublicSiteConfig,
  (typeof basicFields)[number][0] | 'accentColor' | 'defaultLocale' | 'indexingEnabled' | 'maintenanceEnabled' | 'maintenanceMessage'
> & Record<AssetField, string | null>
type Settings = Values & { version: number }
type DraftFile = { file: File; url: string }
type DraftFiles = Partial<Record<AssetField, DraftFile>>

const fields = {
  basic: basicFields.map(([key]) => key),
  brand: [...BRAND_ASSET_FIELDS, 'accentColor'],
  advanced: ['defaultLocale', 'indexingEnabled', 'maintenanceEnabled', 'maintenanceMessage'],
} satisfies Record<string, (keyof Values)[]>

function assetUrl(id: string | null) {
  return id ? `/api/public/site/assets/${id.slice(4)}` : '/logo.png'
}

function SitePreview({ draft, files }: { draft: Settings; files: DraftFiles }) {
  const logo = files.logoAssetId?.url ?? assetUrl(draft.logoAssetId)
  const darkLogo = files.logoDarkAssetId?.url ?? (draft.logoDarkAssetId ? assetUrl(draft.logoDarkAssetId) : logo)
  const icon = files.faviconAssetId?.url ?? assetUrl(draft.faviconAssetId)
  const name = draft.siteName.trim() || 'SubPanel'
  return <aside className="site-settings-preview" aria-label="草稿预览">
    <h3>登录页预览</h3>
    <div className="site-preview-card site-preview-login">
      <div className="brand"><img className="brand-mark" src={logo} alt="" /><strong>{name}</strong></div>
      {draft.siteDescription && <p>{draft.siteDescription}</p>}
      <Button variant="primary" tabIndex={-1} aria-disabled="true" style={/^#[0-9a-f]{6}$/iu.test(draft.accentColor) ? { backgroundColor: draft.accentColor } : undefined}>登录</Button>
      {draft.footerText && <p>{draft.footerText}</p>}
    </div>
    <h3>用户端导航预览</h3>
    <div className="brand site-preview-card site-preview-dark">
      <img className="brand-mark" src={darkLogo} alt="" /><strong>{draft.siteShortName.trim() || name}</strong>
    </div>
    <h3>浏览器标题预览</h3>
    <div className="brand site-preview-card"><img className="site-preview-icon" src={icon} alt="" /><span>{name}</span></div>
  </aside>
}

export function SiteSettingsSection() {
  const { search } = useLocation()
  const requested = new URLSearchParams(search).get('siteTab')
  const active = tabs.find(({ id }) => id === requested) ?? tabs[0]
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
    if (active.id === 'advanced' && changed('maintenanceEnabled') && draft?.maintenanceEnabled) {
      setConfirmMaintenance(true)
    } else {
      void save()
    }
  }

  async function save(confirmed = false) {
    if (!draft || !saved || busy || active.id === 'domains') return
    const keys = fields[active.id].filter(changed)
    if (!keys.length) return
    setBusy(true)
    setError('')
    setFieldError(null)
    let uploading: AssetField | undefined
    try {
      const patch: Record<string, unknown> = {}
      for (const key of keys) patch[key] = draft[key]
      if (confirmed) patch.confirmMaintenance = true
      for (const [index, field] of BRAND_ASSET_FIELDS.entries()) {
        const image = files[field]
        if (active.id !== 'brand' || !image) continue
        uploading = field
        const { asset } = await api<{ asset: { id: string } }>(`/api/admin/site/assets?kind=${BRAND_IMAGE_KINDS[index]}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: image.file,
        })
        patch[field] = asset.id
      }
      uploading = undefined
      const { settings } = await api<{ settings: Settings }>(settingsUrl, {
        method: 'PATCH',
        headers: { 'If-Match': `"${saved.version}"` },
        body: jsonBody(patch),
      })
      const untouchedDrafts = Object.values(fields).flat().filter((field) => !keys.includes(field) && changed(field))
      setDraft({ ...settings, ...Object.fromEntries(untouchedDrafts.map((key) => [key, draft[key]])) })
      setSaved(settings)
      if (active.id === 'brand') BRAND_ASSET_FIELDS.forEach((field) => updateFile(field))
      toast.notify('站点设置已保存')
      window.dispatchEvent(new Event('site-settings-saved'))
    } catch (cause) {
      const message = cause instanceof ApiClientError ? cause.message : '保存站点设置失败'
      const details = cause instanceof ApiClientError ? cause.details : null
      const detailField = details && typeof details === 'object' && 'field' in details ? details.field : null
      const field = uploading ?? detailField
      if (typeof field === 'string') {
        setFieldError({ field, message })
        requestAnimationFrame(() => {
          const control = document.getElementById(`site-field-${field}`)
          const target = control?.hidden ? control.parentElement?.querySelector('button') : control
          target?.focus()
        })
      } else {
        setError(message)
      }
      setConflict(cause instanceof ApiClientError && (cause.status === 409 || cause.status === 412))
    } finally {
      setBusy(false)
    }
  }

  const params = new URLSearchParams(search)
  const tabLinks = tabs.map(({ id, label }) => {
    const query = new URLSearchParams(params)
    query.set('siteTab', id)
    return { label: id !== 'domains' && fields[id].some(changed) ? `${label} · 未保存` : label, to: `${pagePath}?${query}` }
  })
  const errorFor = (field: string) => fieldError?.field === field ? fieldError.message : undefined

  return <>
    <div className="site-settings-tab-row">
      <DetailTabs label="站点设置" tabs={tabLinks} activeTo={tabLinks[tabs.indexOf(active)].to} />
      {saved ? <span className="sys-hint">版本 {saved.version}</span> : null}
    </div>
    {active.id === 'domains' ? <DomainSettingsSection showPlatforms={false} hideTitle /> : <Section>
      {error && <ErrorState message={error} onRetry={!draft ? () => { void load() } : undefined} />}
      {conflict && <Button onClick={() => { void load(saved ?? undefined) }}>载入最新版本并保留草稿</Button>}
      {!draft && !error && <LoadingState label="正在加载站点设置" />}
      {draft && <div className="site-settings-grid" data-preview={active.id !== 'advanced'}>
        <form className="sys-form" noValidate onSubmit={submit}>
          <fieldset className="site-settings-fields" disabled={busy}>
            {active.id === 'basic' && basicFields.map(([field, label, type]) =>
              <FormField key={field} label={label} htmlFor={`site-field-${field}`} error={errorFor(field)}>
                {(control) => type === 'textarea'
                  ? <Textarea {...control} rows={3} value={draft[field]} onChange={(event) => update(field, event.currentTarget.value)} />
                  : <Input {...control} type={type} required={field === 'siteName'} value={draft[field]} onChange={(event) => update(field, event.currentTarget.value)} />}
              </FormField>)}
            {active.id === 'brand' && <>
              {BRAND_ASSET_FIELDS.map((field, index) => <FormField key={field} label={assetLabels[index]} htmlFor={`site-field-${field}`} error={errorFor(field)}>
                {(control) => <div>
                  <FileInput {...control} aria-label={`选择${assetLabels[index]}`} accept={field === 'faviconAssetId' ? '.png,.jpg,.jpeg,.webp,.ico' : '.png,.jpg,.jpeg,.webp'} onChange={(event) => {
                    const file = event.currentTarget.files?.[0]
                    if (file) updateFile(field, file)
                    event.currentTarget.value = ''
                  }} />
                  {files[field] && <span className="site-settings-filename">{files[field].file.name}</span>}
                  {(draft[field] || files[field]) && <Button type="button" variant="secondary" onClick={() => {
                    updateFile(field)
                    update(field, null)
                  }}>移除{assetLabels[index]}</Button>}
                </div>}
              </FormField>)}
              <FormField label="品牌强调色" htmlFor="site-field-accentColor" error={errorFor('accentColor')}>
                {(control) => <Input {...control} placeholder="#336699" value={draft.accentColor} onChange={(event) => update('accentColor', event.currentTarget.value)} />}
              </FormField>
            </>}
            {active.id === 'advanced' && <>
              <FormField label="默认语言" htmlFor="site-field-defaultLocale" error={errorFor('defaultLocale')}>
                {(control) => <FormSelect {...control} value={draft.defaultLocale} onChange={(event) => {
                  const value = SITE_LOCALES.find((locale) => locale === event.currentTarget.value)
                  if (value) update('defaultLocale', value)
                }}>{SITE_LOCALES.map((locale) => <option key={locale} value={locale}>{SITE_LOCALE_LABELS[locale]}</option>)}</FormSelect>}
              </FormField>
              <FormField label="允许搜索引擎索引公开页面" htmlFor="site-field-indexingEnabled" error={errorFor('indexingEnabled')}>
                {(control) => <Checkbox {...control} checked={draft.indexingEnabled} onChange={(event) => update('indexingEnabled', event.currentTarget.checked)} />}
              </FormField>
              <FormField label="维护模式" htmlFor="site-field-maintenanceEnabled" error={errorFor('maintenanceEnabled')}>
                {(control) => <Checkbox {...control} checked={draft.maintenanceEnabled} onChange={(event) => update('maintenanceEnabled', event.currentTarget.checked)} />}
              </FormField>
              <FormField label="维护提示" htmlFor="site-field-maintenanceMessage" error={errorFor('maintenanceMessage')}>
                {(control) => <Textarea {...control} value={draft.maintenanceMessage} onChange={(event) => update('maintenanceMessage', event.currentTarget.value)} />
                }
              </FormField>
            </>}
          </fieldset>
          <FormActions><Button type="submit" variant="primary" disabled={busy || conflict || !fields[active.id].some(changed)}>{busy ? '保存中' : '保存设置'}</Button></FormActions>
        </form>
        {active.id !== 'advanced' && <SitePreview draft={draft} files={files} />}
      </div>}
    </Section>}
    <ConfirmDialog open={confirmMaintenance} title="开启维护模式？"
      description="用户页面和交互接口将暂时不可用。订阅下载和管理员入口仍可访问"
      confirmLabel="开启维护模式" danger onClose={() => setConfirmMaintenance(false)}
      onConfirm={() => { setConfirmMaintenance(false); void save(true) }} />
    <ConfirmDialog open={blocker.state === 'blocked'} title="离开站点设置？" description="未保存的站点设置将丢失"
      confirmLabel="放弃修改并离开" danger confirmDisabled={busy}
      onClose={() => blocker.reset?.()} onConfirm={() => blocker.proceed?.()} />
  </>
}
