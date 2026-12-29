import { useToast } from '../../ui/Toast'
import { FormRow } from '../../ui/FormField'
import { ArrowDown, ArrowUp, X, ExternalLink } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { useSession } from '../../app/session'
import { isEditorConfiguration, readSettingsCache, writeSettingsCache } from './settings-cache'
import { homeShortcutDestinationIds, type HomeShortcutDestinationId, type HomeShortcutItem, type HomeShortcutIconName, homeShortcutIconNames, defaultHomeShortcuts, getHomeShortcutIcon, validateHomeShortcutItems } from '../../../shared/home-shortcuts'
import { Button } from '../../ui/Button'
import { FormSelect, Input } from '../../ui/Controls'
import { InlineMessage } from '../../ui/InlineMessage'
import { SettingsActionBar, SettingsIconButton } from '../../ui/SettingsActionBar'
import './home-shortcuts.css'

const path = '/api/admin/system/home-shortcuts'

type Configuration = {
  schemaVersion: number
  revision: number
  items: unknown
  defaultItems: HomeShortcutItem[]
  modules: { knowledge: boolean; downloads: boolean | null; nodes?: boolean; subscriptions?: boolean }
}

function supported(config: Configuration): config is Configuration & { items: HomeShortcutItem[] } {
  return config.schemaVersion === 1 && validateHomeShortcutItems(config.items)
}

function sameItems(left: unknown, right: readonly HomeShortcutItem[]) {
  if (!Array.isArray(left) || left.length !== right.length) return false
  return left.every((item, index) => {
    if (!item || typeof item !== 'object') return false
    const r = right[index]
    return item.id === r.id && item.type === r.type && item.enabled === r.enabled && item.target === r.target
      && item.label === r.label && item.icon === r.icon
  })
}

function destinationInfo(id: HomeShortcutDestinationId) {
  const map: Record<HomeShortcutDestinationId, { label: string; icon: HomeShortcutIconName }> = {
    subscriptions: { label: '订阅', icon: 'rss' },
    nodes: { label: '节点', icon: 'network' },
    notices: { label: '公告', icon: 'bell' },
    tickets: { label: '工单', icon: 'life-buoy' },
    knowledge: { label: '知识库', icon: 'book-open' },
    downloads: { label: '下载', icon: 'download' },
  }
  return map[id]
}

function displayItem(item: HomeShortcutItem, modules: { knowledge: boolean; downloads: boolean | null; nodes?: boolean; subscriptions?: boolean }) {
  if (item.type === 'internal') {
    const info = destinationInfo(item.target as HomeShortcutDestinationId)
    const disabled = (item.target === 'downloads' && modules.downloads === false)
      || (item.target === 'knowledge' && modules.knowledge === false)
      || (item.target === 'nodes' && modules.nodes === false)
      || (item.target === 'subscriptions' && modules.subscriptions === false)
    return { label: item.label ?? info.label, icon: info.icon, disabled }
  }
  return { label: item.label, icon: item.icon ?? 'external-link', disabled: false }
}

export function HomeShortcutsEditor({ onGuardChange }: { onGuardChange?: (dirty: boolean) => void } = {}) {
  const addHeadingId = useId()
  const validationId = useId()
  const { user } = useSession()
  const userId = user?.id
  // First frame renders this account's cached configuration
  // (settings-cache.ts); the fetch below corrects it in place.
  const toast = useToast()
  const [ownerId, setOwnerId] = useState(userId)
  const [base, setBase] = useState<Configuration | undefined>(
    () => readSettingsCache('admin-home-shortcuts', userId, isEditorConfiguration) as Configuration | undefined,
  )
  const [draft, setDraft] = useState<HomeShortcutItem[]>(() => base && supported(base) ? base.items : [])
  const [latest, setLatest] = useState<Configuration>()
  const [pending, setPending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const adopt = useCallback((config: Configuration) => {
    writeSettingsCache('admin-home-shortcuts', userId, config)
    setBase(config)
    setDraft(supported(config) ? config.items : [])
    setLatest(undefined)
  }, [userId])

  if (ownerId !== userId) {
    const cached = readSettingsCache('admin-home-shortcuts', userId, isEditorConfiguration) as Configuration | undefined
    setOwnerId(userId)
    setBase(cached)
    setDraft(cached && supported(cached) ? cached.items : [])
    setLatest(undefined)
    setError('')
  }

  // Revalidation must not clobber edits made against the cached
  // configuration while it was in flight.
  const latestState = useRef({ base, draft, pending })
  useEffect(() => { latestState.current = { base, draft, pending } })

  useEffect(() => {
    const controller = new AbortController()
    void api<Configuration>(path, { signal: controller.signal }).then(config => {
      if (controller.signal.aborted) return
      writeSettingsCache('admin-home-shortcuts', userId, config)
      const current = latestState.current
      const edited = !!current.base && supported(current.base) && !sameItems(current.base.items, current.draft)
      if (!current.base || (!edited && !current.pending)) {
        adopt(config)
      } else if (config.revision !== current.base.revision || config.schemaVersion !== current.base.schemaVersion) {
        setLatest(config)
        setError('配置已更新，请载入最新顺序')
      } else {
        setBase(config)
      }
    }).catch(() => {
      if (!controller.signal.aborted) (latestState.current.base ? toast.notifyError : setError)(latestState.current.base ? '加载失败，当前显示上次的配置' : '加载失败，请重试')
    })
    return () => controller.abort()
  }, [attempt, userId, adopt])

  const canRestore = base?.schemaVersion === 1
  const dirty = canRestore && !sameItems(base.items, draft)
  // The unified page owns the single router blocker (React Router only
  // consults one); this editor only reports its guard state.
  useEffect(() => {
    onGuardChange?.(dirty || pending)
  }, [dirty, pending, onGuardChange])

  function edit(items: HomeShortcutItem[]) {
    setDraft(items)
  }

  async function save() {
    if (!base || !dirty || latest || pending) return
    setPending(true)
    setError('')
    try {
      adopt(await api<Configuration>(path, {
        method: 'PUT', body: jsonBody({ expectedRevision: base.revision, items: draft }),
      }))
      toast.notify('已保存')
    } catch (cause) {
      const conflict = cause instanceof ApiClientError && cause.status === 409
      const current = (conflict ? (cause.details as { current?: Configuration } | undefined)?.current : undefined)
        ?? await api<Configuration>(path).catch(() => undefined)
      if (!conflict && current && supported(current) && sameItems(current.items, draft)) {
        adopt(current)
        toast.notify('已保存')
      } else if (current && (conflict || current.revision !== base.revision ||
        current.schemaVersion !== base.schemaVersion || (supported(base) && !supported(current)))) {
        writeSettingsCache('admin-home-shortcuts', userId, current)
        setLatest(current)
        setError('配置已更新，请载入最新顺序')
      } else {
        toast.notifyError('保存失败，草稿已保留')
      }
    } finally {
      setPending(false)
    }
  }

  function move(index: number, offset: number) {
    const next = [...draft]
    next[index] = draft[index + offset]
    next[index + offset] = draft[index]
    edit(next)
  }

  function removeItem(id: string) {
    edit(draft.filter(item => item.id !== id))
  }

  function addInternal(id: HomeShortcutDestinationId) {
    edit([...draft, { id: crypto.randomUUID(), type: 'internal', enabled: true, target: id }])
  }

  function addExternal() {
    const id = crypto.randomUUID()
    edit([...draft, { id, type: 'external', enabled: true, target: '', label: '', icon: 'external-link' }])
  }

  function updateItem(index: number, patch: Partial<HomeShortcutItem>) {
    const next = [...draft]
    next[index] = { ...next[index], ...patch }
    edit(next)
  }

  const modules = latest?.modules ?? base?.modules
  const readOnly = !!base && (!supported(base) || (!!latest && !supported(latest)))
  const canEdit = !!base && !readOnly && !pending

  const availableInternal = homeShortcutDestinationIds.filter(id => !draft.some(item => item.type === 'internal' && item.target === id))
  const validationError = dirty && !validateHomeShortcutItems(draft) ? '外部入口须填写标题与 HTTPS 链接' : ''

  const preview = draft.filter(item => item.enabled && !displayItem(item, modules ?? { knowledge: true, downloads: true }).disabled)

  const retry = !base && error ? () => {
    setError('')
    setAttempt(previous => previous + 1)
  } : undefined

  const statusText = !base && !error ? '加载中' : ''
  return <div className="user-settings-editor-block">
    {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
    {statusText ? <p role="status">{statusText}</p> : null}
    {retry ? <SettingsActionBar><Button type="button" onClick={retry}>重试</Button></SettingsActionBar> : null}
    {readOnly && <p role="status">{base?.schemaVersion === 1 && !latest
      ? '顺序无法读取，可恢复默认'
      : '配置版本较新，仅可查看'}</p>}
    {latest && <SettingsActionBar>
      <p>最新顺序：{supported(latest) ? latest.items.map(item => displayItem(item, latest.modules).label).join('、') : '无法读取'}</p>
      <Button type="button" onClick={() => { adopt(latest); setError('') }}>重新载入</Button>
      {supported(latest) && <Button type="button" onClick={() => {
        setBase(latest)
        setLatest(undefined)
        setError('')
        toast.notify('已采用最新版本')
      }}>保留草稿并采用最新版本</Button>}
    </SettingsActionBar>}
    {base && <div className="home-shortcuts-editor">
      <div>
        <h3>当前快捷入口</h3>
        {supported(base) ? <ol className="home-shortcuts-items">
          {draft.map((item, index) => {
            const { label, icon: iconName, disabled } = displayItem(item, modules ?? { knowledge: true, downloads: true })
            const Icon = getHomeShortcutIcon(iconName)
            return <li key={item.id} className={disabled ? 'disabled' : ''}>
              <span className="home-shortcut-name"><Icon aria-hidden={true} size={18} />{label}</span>
              {disabled && <small>模块停用，用户暂不可见</small>}
              <label>
                <input type="checkbox" checked={item.enabled} disabled={!canEdit}
                  onChange={e => updateItem(index, { enabled: e.currentTarget.checked })} />
                启用
              </label>
              <FormRow label="类型" htmlFor={`shortcut-type-${item.id}`}>
                <FormSelect id={`shortcut-type-${item.id}`} value={item.type} disabled={!canEdit} onChange={e => {
                  const { id, enabled } = item
                  const next: HomeShortcutItem = e.currentTarget.value === 'internal'
                    ? { id, enabled, type: 'internal', target: availableInternal[0] }
                    : { id, enabled, type: 'external', target: '', label: '' }
                  edit(draft.map((entry, position) => position === index ? next : entry))
                }}>
                  <option value="internal" disabled={item.type === 'external' && !availableInternal.length}>站内入口</option>
                  <option value="external">外部链接</option>
                </FormSelect>
              </FormRow>
              <SettingsActionBar>
                <SettingsIconButton aria-label={`上移${label}`} disabled={!canEdit || index === 0} onClick={() => move(index, -1)}><ArrowUp aria-hidden="true" size={16} /></SettingsIconButton>
                <SettingsIconButton aria-label={`下移${label}`} disabled={!canEdit || index >= draft.length - 1} onClick={() => move(index, 1)}><ArrowDown aria-hidden="true" size={16} /></SettingsIconButton>
                <SettingsIconButton aria-label={`移除${label}`} disabled={!canEdit} onClick={() => removeItem(item.id)}><X aria-hidden="true" size={16} /></SettingsIconButton>
              </SettingsActionBar>
              {item.type === 'internal' ? (
                <div className="home-shortcut-internal-meta">
                  <FormRow label="目的地" htmlFor={`shortcut-destination-${item.id}`}>
                    <FormSelect id={`shortcut-destination-${item.id}`} value={item.target} disabled={!canEdit} onChange={e => updateItem(index, { target: e.currentTarget.value })}>
                      {homeShortcutDestinationIds.filter(id => id === item.target || availableInternal.includes(id))
                        .map(id => <option key={id} value={id}>{destinationInfo(id).label}</option>)}
                    </FormSelect>
                  </FormRow>
                  {item.label && <small>自定义标题：{item.label}</small>}
                </div>
              ) : (
                <div className="home-shortcut-external-fields">
                  <FormRow label="链接" htmlFor={`shortcut-target-${item.id}`}>
                    <Input id={`shortcut-target-${item.id}`} type="url" placeholder="https://example.com" value={item.target} disabled={!canEdit}
                      onChange={e => updateItem(index, { target: e.currentTarget.value })} />
                  </FormRow>
                  <FormRow label="标题 *" htmlFor={`shortcut-label-${item.id}`}>
                    <Input id={`shortcut-label-${item.id}`} type="text" maxLength={32} placeholder="入口名称" value={item.label ?? ''} disabled={!canEdit}
                      onChange={e => updateItem(index, { label: e.currentTarget.value })} />
                  </FormRow>
                  <FormRow label="图标" htmlFor={`shortcut-icon-${item.id}`}>
                    <FormSelect id={`shortcut-icon-${item.id}`} value={item.icon ?? 'external-link'} disabled={!canEdit}
                      onChange={e => updateItem(index, { icon: e.currentTarget.value as HomeShortcutIconName })}>
                      {homeShortcutIconNames.map(name => <option key={name} value={name}>{name}</option>)}
                    </FormSelect>
                  </FormRow>
                </div>
              )}
            </li>
          })}
        </ol> : <p>无法读取已保存的顺序</p>}
        {!readOnly && <>
          <h3 id={addHeadingId}>添加入口</h3>
          {draft.length >= 6 && <p>已达上限（6 个）</p>}
          <div role="group" aria-labelledby={addHeadingId} aria-describedby={validationError ? validationId : undefined}>
            <SettingsActionBar>
              {availableInternal.map(id => {
                const info = destinationInfo(id)
                const Icon = getHomeShortcutIcon(info.icon)
                return <Button type="button" key={id} aria-label={`添加${info.label}`}
                  disabled={!canEdit || draft.length >= 6}
                  onClick={() => addInternal(id)}><Icon aria-hidden={true} size={16} />{info.label}</Button>
              })}
              <Button type="button" aria-label="添加外部链接"
                disabled={!canEdit || draft.length >= 6}
                onClick={addExternal}><ExternalLink aria-hidden="true" size={16} />外部链接</Button>
            </SettingsActionBar>
            <div id={validationId} style={{height: '2lh'}}>{validationError && <InlineMessage tone="error">{validationError}</InlineMessage>}</div>
          </div>
        </>}
      </div>
      {(supported(base) || dirty) && <div>
        <h3>预览</h3>
        <div className="home-shortcuts-preview" role="list" aria-label="首页快捷入口预览">
          {preview.map(item => {
            const { label, icon: iconName } = displayItem(item, modules ?? { knowledge: true, downloads: true })
            const Icon = getHomeShortcutIcon(iconName)
            return <div key={item.id} className="home-shortcut-preview-item" role="listitem">
              <Icon aria-hidden={true} size={20} />
              <span>{label}</span>
              {item.type === 'external' && <ExternalLink aria-hidden="true" size={14} className="external-indicator" />}
            </div>
          })}
          {preview.length === 0 && <p className="sys-hint">无可见入口</p>}
        </div>
      </div>}
    </div>}
    {base && canRestore && (!readOnly || !latest) && <SettingsActionBar>
      <Button variant="primary" type="button" loading={pending} disabled={!dirty || !!latest || !!validationError} onClick={() => void save()}>保存</Button>
      <Button type="button" disabled={pending} onClick={() => edit(base.defaultItems ?? [...defaultHomeShortcuts])}>恢复默认</Button>
    </SettingsActionBar>}
  </div>
}