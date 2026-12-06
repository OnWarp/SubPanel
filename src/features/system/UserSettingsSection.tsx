import { useCallback, useEffect, useRef, useState } from 'react'
import { useBeforeUnload, useBlocker, useLocation } from 'react-router-dom'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Controls'
import { FormField } from '../../ui/FormField'
import { InlineMessage } from '../../ui/InlineMessage'
import { Select } from '../../ui/Select'
import { SettingsActionBar, SettingsConfirmation, SettingsSection } from '../../ui/SettingsActionBar'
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
  type UserSettingsSectionId,
} from '../../../shared/user-settings-registry'
import { HomeShortcutsEditor } from './HomeShortcutsSection'
import { UserNavigationEditor } from './UserNavigationSection'
import './user-settings.css'

const path = '/api/admin/system/user-settings'
const groups = ['primary', 'shared', 'related'] as const
/** Edited by the embedded navigation and shortcuts editors, not by scalar rows. */
const editorKeys = new Set(['user_mobile_navigation', 'home_shortcuts'])

type SnapshotRow = { id: number; revision: number; source: string; created_at: string; created_by: string }
const snapshotSourceLabels: Record<string, string> = {
  'user-settings': '整页保存',
  'user-navigation': '底栏保存',
  'home-shortcuts': '快捷入口保存',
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

function summarize(definition: UserSettingDefinition, value: unknown): string {
  if (definition.key === 'subscription_primary_domain') {
    const domain = value as { hostname?: string | null; origin?: string | null }
    if (!domain?.hostname) return '未配置订阅主域'
    return domain.origin ? domain.hostname : `${domain.hostname}（未验证或未启用）`
  }
  if (definition.key === 'primary_subscription_domain_id') {
    return value ? `${String(value)}（遗留，代码已不读取，不迁移）` : '无此键'
  }
  if (definition.key === 'share_settings') {
    const share = value as { enabled?: boolean; createAllowed?: boolean; maxSharesPerSubscription?: number; maxActiveSharesPerUser?: number; maxValidityDays?: number }
    return `分享${share?.enabled ? '已开启' : '已关闭'}，创建分享${share?.createAllowed ? '允许' : '关闭'}。每订阅最多 ${share?.maxSharesPerSubscription ?? 0} 条，每用户有效分享最多 ${share?.maxActiveSharesPerUser ?? 0} 条，最长 ${share?.maxValidityDays ?? 0} 天。与套餐兑换无关。`
  }
  if (definition.key === 'notifications_enabled') return value === true ? '已开启（管理端 Telegram）' : '关闭（管理端 Telegram，不是用户邮件）'
  if (definition.key === 'notification_targets' || definition.key === 'notification_rules') {
    const count = value as { total?: number; enabled?: number }
    return `已启用 ${count?.enabled ?? 0} / ${count?.total ?? 0}`
  }
  if (value && typeof value === 'object' && 'present' in value) return value.present ? '已配置' : '未配置'
  return displayValue(value)
}

function platformText(value: unknown): { enabled: string; disabled: string } {
  const rows = Array.isArray(value) ? value as { displayName?: string; platform?: string; enabled?: boolean }[] : []
  const name = (row: { displayName?: string; platform?: string }) => row.displayName || row.platform || '未命名'
  const enabled = rows.filter(row => row.enabled).map(name)
  const disabled = rows.filter(row => !row.enabled).map(name)
  return { enabled: enabled.join('、') || '无', disabled: disabled.join('、') || '无' }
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
  const [snapshot, setSnapshot] = useState<UserSettingsDocument>()
  const [draft, setDraft] = useState<Record<string, unknown>>({})
  const [conflict, setConflict] = useState<UserSettingsDocument>()
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})
  const [pending, setPending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [snapshots, setSnapshots] = useState<SnapshotRow[]>()
  const location = useLocation()
  // Legacy entries redirect here with a section hash.
  const [sectionId, setSectionId] = useState<UserSettingsSectionId>(() =>
    userSettingsSections.find(item => item.anchor === location.hash.slice(1))?.id ?? 'navigation')

  const loadSnapshots = useCallback(() => {
    void api<{ snapshots: SnapshotRow[] }>(`${path}/snapshots`).then(result => {
      setSnapshots(result.snapshots)
    }).catch(() => setSnapshots([]))
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void api<UserSettingsDocument>(path, { signal: controller.signal }).then(document => {
      if (controller.signal.aborted) return
      setSnapshot(document)
      setDraft(writableDraft(document))
      setError('')
    }).catch(() => {
      if (!controller.signal.aborted) setError('加载用户端设置失败，请重试')
    })
    loadSnapshots()
    return () => controller.abort()
  }, [attempt, loadSnapshots])

  // Legacy entries redirect here with a section hash; the target partition
  // only renders after the document loads, so reveal it once then.
  const revealedAnchor = useRef(false)
  useEffect(() => {
    if (!snapshot || revealedAnchor.current) return
    const target = document.getElementById(location.hash.slice(1))
    if (!target) return
    revealedAnchor.current = true
    const reveal = () => target.scrollIntoView({ block: 'start' })
    reveal()
    requestAnimationFrame(reveal)
  }, [snapshot, location.hash])

  const dirty = snapshot ? changedKeys(snapshot, draft) : []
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
    setSnapshot(document)
    setDraft(writableDraft(document))
    setConflict(undefined)
    setFieldErrors({})
    setError('')
    setStatus(nextStatus)
  }

  function discard() {
    if (!snapshot) return
    setDraft(writableDraft(snapshot))
    setFieldErrors({})
    setError('')
    setStatus('')
  }

  function reapply() {
    if (!snapshot || !conflict) return
    const pendingKeys = changedKeys(snapshot, draft)
    const next = writableDraft(conflict)
    for (const key of pendingKeys) next[key] = draft[key]
    setSnapshot(conflict)
    setDraft(next)
    setConflict(undefined)
    setError('')
    setStatus('已载入最新版本，请确认修改后保存')
  }

  async function save() {
    if (!snapshot || dirty.length === 0 || pending) return
    setPending(true)
    setStatus('')
    setError('')
    const changes = Object.fromEntries(dirty.map(key => [key, draft[key]]))
    try {
      adopt(await api<UserSettingsDocument>(path, {
        method: 'PUT',
        body: jsonBody({ expectedRevision: snapshot.revision, changes }),
      }), '用户端设置已保存')
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.status === 409) {
        const current = conflictDocument(cause)
        if (current) setConflict(current)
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

  // plan §5: restore a snapshotted version as a new revision (never rewinds the
  // version counter, so later admin changes stay recorded in the audit trail).
  async function rollback(snapshotId: number) {
    if (!snapshot || pending) return
    setPending(true)
    setStatus('')
    setError('')
    try {
      const document = await api<UserSettingsDocument>(`${path}/rollback`, {
        method: 'POST',
        body: jsonBody({ expectedRevision: snapshot.revision, snapshotId }),
      })
      adopt(document, `已回滚到版本 ${document.revision}`)
      loadSnapshots()
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.status === 409) {
        const current = conflictDocument(cause)
        if (current) setConflict(current)
        setError('配置已更新，请查看冲突项后再回滚')
      } else {
        setError(cause instanceof ApiClientError ? cause.message : '回滚失败')
      }
    } finally {
      setPending(false)
    }
  }

  function jump(id: string) {
    const section = userSettingsSections.find(item => item.id === id)
    if (!section) return
    setSectionId(section.id)
    const target = document.getElementById(section.anchor)
    if (!target) return
    // The section picker refocuses its trigger after onChange, which scrolls
    // the workspace back to the top. Scroll again once that focus settles.
    const reveal = () => target.scrollIntoView({ block: 'start' })
    reveal()
    requestAnimationFrame(reveal)
  }

  if (!snapshot) {
    return <SettingsSection title="用户端设置" error={error} status={error ? '' : '正在加载用户端设置'} onRetry={error ? () => { setError(''); setAttempt(current => current + 1) } : undefined}>
      <p className="user-settings-meta">五分区设置从统一读层加载。</p>
    </SettingsSection>
  }

  const conflictItems: ConflictItem[] = conflict ? userSettingDefinitions.flatMap(definition => {
    const before = snapshot.fields[definition.key]?.value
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
    <p className="user-settings-meta">当前版本 {snapshot.revision}</p>
    {status ? <p role="status">{pending ? '正在保存用户端设置' : status}</p> : null}
    {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
    <nav className="user-settings-anchors" aria-label="用户端设置分区">
      {userSettingsSections.map(section => <a key={section.id} href={`#${section.anchor}`}>{section.label}</a>)}
    </nav>
    <div className="user-settings-picker">
      <Select label="分区" value={sectionId} options={userSettingsSections.map(section => ({ value: section.id, label: section.label }))} onChange={jump} />
    </div>
    {conflict ? <section className="user-settings-conflict" aria-label="版本冲突">
      <h2>版本冲突</h2>
      <p>其他人已保存版本 {conflict.revision}。刷新后可以重新应用你这次的修改。</p>
      {conflictItems.length === 0 ? <p>没有字段差异。</p> : <ul>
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
    {userSettingsSections.map(section => <div key={section.id} id={section.anchor} className="user-settings-partition">
      <SettingsSection title={section.label}>
        {section.id === 'navigation' ? <UserNavigationEditor onGuardChange={navigationGuard} /> : null}
        {groups.map(group => {
          const definitions = userSettingDefinitions.filter(definition => definition.section === section.id && definition.group === group && !editorKeys.has(definition.key))
          if (definitions.length === 0) return null
          const links = definitions.filter(definition => definition.linkPlacement === 'group' && definition.manageHref && definition.manageLabel)
            .filter((definition, index, list) => list.findIndex(item => item.manageHref === definition.manageHref && item.manageLabel === definition.manageLabel) === index)
          return <div key={group}>
            {group === 'shared' ? <h3 className="user-settings-group-title">公共功能</h3> : null}
            {group === 'related' ? <h3 className="user-settings-group-title">相关现状</h3> : null}
            {definitions.map(definition => <SettingRow key={definition.key} definition={definition} field={snapshot.fields[definition.key]} draft={draft} disabled={pending} errorText={fieldErrorText(definition.key, fieldErrors, draft)} onChange={edit} />)}
            {links.length > 0 ? <SettingsActionBar>
              {links.map(definition => <Button key={definition.manageHref} as="link" to={definition.manageHref!}>{definition.manageLabel}</Button>)}
            </SettingsActionBar> : null}
          </div>
        })}
        {section.id === 'home' ? <HomeShortcutsEditor onGuardChange={homeGuard} /> : null}
      </SettingsSection>
    </div>)}
    <section className="user-settings-snapshots" aria-label="版本快照">
      <h2>版本快照</h2>
      <p className="user-settings-meta">验证期内每次保存都会保留配置快照。回滚按版本恢复为一个新版本，不会覆盖上线后的管理员修改。</p>
      {snapshots === undefined ? <p className="user-settings-meta">正在加载快照…</p> : null}
      {snapshots && snapshots.length === 0 ? <p className="user-settings-meta">暂无快照</p> : null}
      {snapshots && snapshots.length > 0 ? <ul className="user-settings-snapshot-list">
        {snapshots.map(row => (
          <li key={row.id}>
            <span>版本 {row.revision} · {snapshotSourceLabels[row.source] ?? row.source} · {row.created_at} · {row.created_by}</span>
            <Button type="button" variant="ghost" disabled={pending} onClick={() => void rollback(row.id)}>回滚到此版本</Button>
          </li>
        ))}
      </ul> : null}
    </section>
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
    {definition.control.type === 'switch' ? <FormField label={definition.label} hint={definition.description} error={errorText || undefined}>
      {control => <Switch id={control.id} describedBy={control['aria-describedby']} ariaLabel={definition.label} checked={draft[definition.key] === true} disabled={controlDisabled} onChange={checked => onChange(definition.key, checked)} />}
    </FormField> : null}
    {definition.control.type === 'select' ? <FormField label={definition.label} hint={definition.description} error={errorText || undefined}>
      {control => <Select id={control.id} describedBy={control['aria-describedby']} invalid={Boolean(errorText)} label={definition.label} value={String(draft[definition.key] ?? '')} options={[...selectOptions]} disabled={controlDisabled} onChange={value => onChange(definition.key, value)} />}
    </FormField> : null}
    {definition.control.type === 'multi_select' ? <FormField label={definition.label} hint={definition.description} error={errorText || undefined}>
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
    {definition.control.type === 'readonly_list' ? <ReadonlyList definition={definition} field={field} /> : null}
    {definition.control.type === 'readonly_status' ? <FormField label={definition.label} hint={definition.description}>
      {() => <p>{summarize(definition, field?.value)}</p>}
    </FormField> : null}
    {reason ? <p className="user-settings-note">{reason}</p> : null}
    {field?.source === 'invalid' ? <p className="user-settings-note">已保存的值无法读取，当前显示默认值。</p> : null}
    {definition.stageNote ? <p className="user-settings-note">{definition.stageNote}</p> : null}
    {definition.linkPlacement === 'inline' && definition.manageHref && definition.manageLabel ? <SettingsActionBar>
      <Button as="link" to={definition.manageHref}>{definition.manageLabel}</Button>
    </SettingsActionBar> : null}
  </div>
}

function ReadonlyList({ definition, field }: { definition: UserSettingDefinition; field: UserSettingFieldState | undefined }) {
  const text = platformText(field?.value)
  return <div>
    <h3>{definition.label}</h3>
    <p>{definition.description}</p>
    <p>启用：{text.enabled}</p>
    <p>停用：{text.disabled}</p>
  </div>
}
