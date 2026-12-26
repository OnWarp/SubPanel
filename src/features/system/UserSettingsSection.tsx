import { useCallback, useEffect, useRef, useState } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router-dom'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { useSession } from '../../app/session'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Controls'
import { FormField } from '../../ui/FormField'
import { InlineMessage } from '../../ui/InlineMessage'
import { Select } from '../../ui/Select'
import { SettingsActionBar, SettingsConfirmation, SettingsSection } from '../../ui/SettingsActionBar'
import { SectionAnchor } from '../../ui/SectionAnchor'
import { Switch } from '../../ui/Switch'
import {
  dependencyBlock,
  sameSettingValue,
  subscriptionLinkMessage,
  subscriptionLinksMissing,
  userMailItemOptions,
  userSettingDefinitions,
  userSettingsSections,
  type UserSettingDefinition,
  type UserSettingFieldState,
  type UserSettingsDocument,
} from '../../../shared/user-settings-registry'
import { HomeShortcutsEditor } from './HomeShortcutsSection'
import { readSettingsCache, writeSettingsCache } from './settings-cache'
import { UserNavigationEditor } from './UserNavigationSection'
import './user-settings.css'

const path = '/api/admin/system/user-settings'
// Related readonly rows duplicated other settings pages (share, domains,
// platforms, mail credentials, notification counts); they are not rendered.
const groups = ['primary', 'shared'] as const
/** Edited by the embedded navigation and shortcuts editors, not by scalar rows. */
const editorKeys = new Set(['user_mobile_navigation', 'home_shortcuts'])

function isDocument(value: unknown): value is UserSettingsDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const document = value as Partial<UserSettingsDocument>
  return document.schemaVersion === 1 && typeof document.revision === 'number'
    && !!document.fields && typeof document.fields === 'object' && !Array.isArray(document.fields)
}
type ConflictItem = {
  key: string
  label: string
  before: unknown
  current: unknown
  overlap: boolean
}

function writableDraft(document: UserSettingsDocument): Record<string, unknown> {
  const draft: Record<string, unknown> = {}
  for (const definition of userSettingDefinitions) {
    if (!definition.writable) continue
    draft[definition.key] = document.fields[definition.key]?.value ?? definition.defaultValue
  }
  return draft
}

function changedKeys(document: UserSettingsDocument, draft: Record<string, unknown>): string[] {
  return userSettingDefinitions.filter(definition => definition.writable && !sameSettingValue(draft[definition.key], document.fields[definition.key]?.value ?? definition.defaultValue)).map(definition => definition.key)
}

function displayValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? '开' : '关'
  if (typeof value === 'string') {
    const option = userMailItemOptions.find(item => item.value === value)
    if (option) return option.label
    if (value === 'all') return '全部节点'
    if (value === 'subscriptions') return '按订阅'
    return value
  }
  if (Array.isArray(value)) return value.length === 0 ? '空' : value.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('、')
  if (value === null || value === undefined) return '无'
  return JSON.stringify(value)
}

function focusSetting(key: string) {
  const root = document.querySelector(`[data-setting-key="${CSS.escape(key)}"]`)
  if (!(root instanceof HTMLElement)) return
  root.scrollIntoView({ block: 'center' })
  root.querySelector<HTMLElement>('input, [role="combobox"]')?.focus()
}

function fieldErrorsOf(cause: ApiClientError): Record<string, string[]> {
  const details = cause.details as { fieldErrors?: Record<string, string[]> } | undefined
  return details?.fieldErrors ?? {}
}

function conflictDocument(cause: ApiClientError): UserSettingsDocument | undefined {
  const details = cause.details as { current?: UserSettingsDocument } | undefined
  return details?.current?.schemaVersion === 1 ? details.current : undefined
}

export function UserSettingsSection() {
  const { user } = useSession()
  const userId = user?.id
  // First frame renders the last server document cached for this admin
  // account (settings-cache.ts); the fetch below corrects it in place, so
  // revisiting the page no longer shows a loading frame every time.
  const [ownerId, setOwnerId] = useState(userId)
  const [baseline, setBaseline] = useState<UserSettingsDocument | undefined>(
    () => readSettingsCache('admin-user-settings', userId, isDocument),
  )
  const [draft, setDraft] = useState<Record<string, unknown>>(
    () => baseline ? writableDraft(baseline) : {},
  )
  const [conflict, setConflict] = useState<UserSettingsDocument>()
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})
  const [pending, setPending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  if (ownerId !== userId) {
    // Account switch without a remount: show the new account's own cache.
    const cached = readSettingsCache('admin-user-settings', userId, isDocument)
    setOwnerId(userId)
    setBaseline(cached)
    setDraft(cached ? writableDraft(cached) : {})
    setConflict(undefined)
    setError('')
    setStatus('')
  }


  // The revalidation below must not clobber edits made against the cached
  // document while it was in flight; it reads the latest render's state.
  const latest = useRef({ baseline, draft, pending })
  useEffect(() => { latest.current = { baseline, draft, pending } })

  useEffect(() => {
    const controller = new AbortController()
    void api<UserSettingsDocument>(path, { signal: controller.signal }).then(document => {
      if (controller.signal.aborted) return
      writeSettingsCache('admin-user-settings', userId, document)
      const current = latest.current
      const edited = current.baseline ? changedKeys(current.baseline, current.draft).length > 0 : false
      if (!current.baseline || (!edited && !current.pending)) {
        setBaseline(document)
        setDraft(writableDraft(document))
        setError('')
      } else if (document.revision !== current.baseline.revision) {
        // Edited against a stale cache and the server moved on: keep the
        // draft and surface the existing conflict flow instead of losing it.
        setConflict(document)
        setError('配置已更新，请查看冲突项后再保存')
      } else {
        setBaseline(document)
      }
    }).catch(() => {
      if (controller.signal.aborted) return
      setError(latest.current.baseline
        ? '加载用户端设置失败，当前显示上次的配置'
        : '加载用户端设置失败，请重试')
    })
    return () => controller.abort()
  }, [attempt])

  const dirty = baseline ? changedKeys(baseline, draft) : []
  // React Router only consults one blocker per router, so the unified page
  // owns it for its scalar draft and both embedded editors.
  const [editorGuards, setEditorGuards] = useState({ navigation: false, home: false })
  const navigationGuard = useCallback((guarded: boolean) => setEditorGuards(current => ({ ...current, navigation: guarded })), [])
  const homeGuard = useCallback((guarded: boolean) => setEditorGuards(current => ({ ...current, home: guarded })), [])
  const hasDraft = dirty.length > 0 || pending || editorGuards.navigation || editorGuards.home
  const blocker = useBlocker(hasDraft)
  useBeforeUnload(event => {
    if (hasDraft) {
      event.preventDefault()
      event.returnValue = ''
    }
  })

  function edit(key: string, value: unknown) {
    setDraft(current => ({ ...current, [key]: value }))
    setFieldErrors(current => {
      if (!current[key]) return current
      const next = { ...current }
      delete next[key]
      return next
    })
    setStatus('')
  }

  function adopt(document: UserSettingsDocument, nextStatus: string) {
    writeSettingsCache('admin-user-settings', userId, document)
    setBaseline(document)
    setDraft(writableDraft(document))
    setConflict(undefined)
    setFieldErrors({})
    setError('')
    setStatus(nextStatus)
  }

  function discard() {
    if (!baseline) return
    setDraft(writableDraft(baseline))
    setFieldErrors({})
    setError('')
    setStatus('')
  }

  function reapply() {
    if (!baseline || !conflict) return
    const pendingKeys = changedKeys(baseline, draft)
    writeSettingsCache('admin-user-settings', userId, conflict)
    const next = writableDraft(conflict)
    for (const key of pendingKeys) next[key] = draft[key]
    setBaseline(conflict)
    setDraft(next)
    setConflict(undefined)
    setError('')
    setStatus('已载入最新版本，请确认修改后保存')
  }

  async function save() {
    if (!baseline || dirty.length === 0 || pending) return
    setPending(true)
    setStatus('')
    setError('')
    const changes = Object.fromEntries(dirty.map(key => [key, draft[key]]))
    try {
      adopt(await api<UserSettingsDocument>(path, {
        method: 'PUT',
        body: jsonBody({ expectedRevision: baseline.revision, changes }),
      }), '用户端设置已保存')
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.status === 409) {
        const current = conflictDocument(cause)
        if (current) { writeSettingsCache('admin-user-settings', userId, current); setConflict(current) }
        setError('配置已更新，请查看冲突项后再保存')
      } else if (cause instanceof ApiClientError && cause.status === 400) {
        const errors = fieldErrorsOf(cause)
        setFieldErrors(errors)
        const first = Object.keys(errors)[0]
        if (first) focusSetting(first)
        setError(cause.message || '保存失败，草稿已保留')
      } else {
        setError('保存失败，草稿已保留')
      }
    } finally {
      setPending(false)
    }
  }

  if (!baseline) {
    return <SettingsSection error={error} status={error ? '' : '正在加载用户端设置'} onRetry={error ? () => { setError(''); setAttempt(current => current + 1) } : undefined}><></></SettingsSection>
  }

  const conflictItems: ConflictItem[] = conflict ? userSettingDefinitions.flatMap(definition => {
    const before = baseline.fields[definition.key]?.value
    const current = conflict.fields[definition.key]?.value
    if (sameSettingValue(before, current)) return []
    return [{
      key: definition.key,
      label: definition.label,
      before,
      current,
      overlap: definition.writable && dirty.includes(definition.key),
    }]
  }) : []

  return <div className="user-settings">
    {status ? <p role="status">{pending ? '正在保存用户端设置' : status}</p> : null}
    {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
    {conflict ? <section className="user-settings-conflict" aria-label="版本冲突">
      <h2>版本冲突</h2>
      <p>设置已被其他人更新，刷新后可以重新应用你这次的修改</p>
      {conflictItems.length === 0 ? <p>没有字段差异</p> : <ul>
        {conflictItems.map(item => <li key={item.key}>
          {item.label}：读取时{displayValue(item.before)}，当前{displayValue(item.current)}
          {item.overlap ? '。你的修改会在重新应用后覆盖这一项' : ''}
        </li>)}
      </ul>}
      <SettingsActionBar>
        <Button type="button" variant="primary" onClick={reapply}>刷新并重新应用</Button>
        <Button type="button" onClick={() => adopt(conflict, '已载入最新版本')}>载入最新</Button>
      </SettingsActionBar>
    </section> : null}
    {userSettingsSections.map(section => (
      <SectionAnchor key={section.id} id={section.anchor} className="user-settings-partition">
      <SettingsSection title={section.label}>
        {section.id === 'navigation' ? <UserNavigationEditor onGuardChange={navigationGuard} /> : null}
        {groups.map(group => {
          const definitions = userSettingDefinitions.filter(definition => definition.section === section.id && definition.group === group && !editorKeys.has(definition.key))
          if (definitions.length === 0) return null
          const links = definitions.filter(definition => definition.linkPlacement === 'group' && definition.manageHref && definition.manageLabel)
            .filter((definition, index, list) => list.findIndex(item => item.manageHref === definition.manageHref && item.manageLabel === definition.manageLabel) === index)
          return <div key={group}>
            {definitions.map(definition => <SettingRow key={definition.key} definition={definition} field={baseline.fields[definition.key]} draft={draft} disabled={pending} errorText={fieldErrorText(definition.key, fieldErrors, draft)} onChange={edit} />)}
            {links.length > 0 ? <SettingsActionBar>
              {links.map(definition => <Button key={definition.manageHref} as="link" to={definition.manageHref!}>{definition.manageLabel}</Button>)}
            </SettingsActionBar> : null}
          </div>
        })}
        {section.id === 'home' ? <HomeShortcutsEditor onGuardChange={homeGuard} /> : null}
      </SettingsSection>
      </SectionAnchor>
    ))}
    {dirty.length > 0 ? <SettingsActionBar sticky>
      <p>已修改 {dirty.length} 项</p>
      <Button type="button" disabled={pending} onClick={discard}>放弃更改</Button>
      <Button variant="primary" type="button" loading={pending} onClick={() => void save()}>保存更改</Button>
    </SettingsActionBar> : null}
    <SettingsConfirmation open={blocker.state === 'blocked'}
      title={editorGuards.navigation ? '离开用户导航设置？' : editorGuards.home ? '离开首页快捷入口设置？' : '离开用户端设置？'}
      description={editorGuards.navigation || editorGuards.home ? '未保存的草稿将丢失' : '未保存的修改将丢失'}
      cancelLabel="继续编辑" confirmLabel="离开"
      onClose={() => blocker.reset?.()} onConfirm={() => blocker.proceed?.()} />
  </div>
}

function fieldErrorText(key: string, fieldErrors: Record<string, string[]>, draft: Record<string, unknown>): string {
  if (fieldErrors[key]?.[0]) return fieldErrors[key][0]
  if ((key === 'user_settings.subscriptions.show_aggregate' || key === 'user_settings.subscriptions.show_per_plan') && subscriptionLinksMissing(draft)) {
    return subscriptionLinkMessage
  }
  return ''
}

function SettingRow({ definition, field, draft, disabled, errorText, onChange }: {
  definition: UserSettingDefinition
  field: UserSettingFieldState | undefined
  draft: Record<string, unknown>
  disabled: boolean
  errorText: string
  onChange: (key: string, value: unknown) => void
}) {
  const reason = definition.writable ? dependencyBlock(definition, draft) : null
  const controlDisabled = disabled || reason !== null
  const selected = Array.isArray(draft[definition.key]) ? draft[definition.key] as string[] : []
  const selectOptions = definition.control.type === 'select' ? definition.control.options : []
  const multiOptions = definition.control.type === 'multi_select' ? definition.control.options : []
  return <div data-setting-key={definition.key}>
    {definition.control.type === 'switch' ? <FormField label={definition.label} hintTip={definition.description} error={errorText || undefined}>
      {control => <Switch id={control.id} describedBy={control['aria-describedby']} ariaLabel={definition.label} checked={draft[definition.key] === true} disabled={controlDisabled} onChange={checked => onChange(definition.key, checked)} />}
    </FormField> : null}
    {definition.control.type === 'select' ? <FormField label={definition.label} hintTip={definition.description} error={errorText || undefined}>
      {control => <Select id={control.id} describedBy={control['aria-describedby']} invalid={Boolean(errorText)} label={definition.label} value={String(draft[definition.key] ?? '')} options={[...selectOptions]} disabled={controlDisabled} onChange={value => onChange(definition.key, value)} />}
    </FormField> : null}
    {definition.control.type === 'multi_select' ? <FormField label={definition.label} hintTip={definition.description} error={errorText || undefined}>
      {() => <div role="group" aria-label={definition.label}>
        {multiOptions.map(option => <label key={option.value} className="user-settings-check">
          <Checkbox aria-label={option.label} checked={selected.includes(option.value)} disabled={controlDisabled} onChange={event => {
            const next = event.currentTarget.checked ? [...selected, option.value] : selected.filter(item => item !== option.value)
            onChange(definition.key, [...next].sort())
          }} />
          <span>{option.label}</span>
        </label>)}
      </div>}
    </FormField> : null}
    {reason ? <p className="user-settings-note">{reason}</p> : null}
    {field?.source === 'invalid' ? <p className="user-settings-note">已保存的值无法读取，当前显示默认值</p> : null}
    {definition.stageNote ? <p className="user-settings-note">{definition.stageNote}</p> : null}
    {definition.linkPlacement === 'inline' && definition.manageHref && definition.manageLabel ? <SettingsActionBar>
      <Button as="link" to={definition.manageHref}>{definition.manageLabel}</Button>
    </SettingsActionBar> : null}
  </div>
}

