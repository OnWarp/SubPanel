import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { configurableUserMobileDestinations, isValidUserMobileNavigation, maxUserMobileItems, minUserMobileItems,
  type UserMobileDestinationId } from '../../../shared/user-mobile-navigation'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { useSession } from '../../app/session'
import { isEditorConfiguration, readSettingsCache, writeSettingsCache } from './settings-cache'
import { resolveUserNavigation, userDestinationMap } from '../../app/user-destinations'
import { UserMobileDock } from '../../app/UserMobileDock'
import { Button } from '../../ui/Button'
import { InlineMessage } from '../../ui/InlineMessage'
import { SettingsActionBar, SettingsIconButton } from '../../ui/SettingsActionBar'
import './user-navigation.css'

const path = '/api/admin/system/user-navigation'

type Configuration = {
  schemaVersion: number
  revision: number
  items: unknown
  defaultItems: UserMobileDestinationId[]
  modules: { knowledge: boolean; downloads: boolean | null; nodes?: boolean; subscriptions?: boolean }
}

function supported(config: Configuration): config is Configuration & { items: UserMobileDestinationId[] } {
  return config.schemaVersion === 1 && isValidUserMobileNavigation(config.items)
}

function sameItems(left: unknown, right: readonly UserMobileDestinationId[]) {
  return Array.isArray(left) && left.length === right.length && left.every((id, index) => id === right[index])
}

function label(id: unknown) {
  if (typeof id !== 'string') return '无法识别的入口'
  return Object.hasOwn(userDestinationMap, id) ? userDestinationMap[id as UserMobileDestinationId].label : id
}

export function UserNavigationEditor({ onGuardChange }: { onGuardChange?: (dirty: boolean) => void } = {}) {
  const addHeadingId = useId()
  const validationId = useId()
  const { user } = useSession()
  const userId = user?.id
  // First frame renders this account's cached configuration
  // (settings-cache.ts); the fetch below corrects it in place.
  const [ownerId, setOwnerId] = useState(userId)
  const [base, setBase] = useState<Configuration | undefined>(
    () => readSettingsCache('admin-user-navigation', userId, isEditorConfiguration) as Configuration | undefined,
  )
  const [draft, setDraft] = useState<UserMobileDestinationId[]>(() => base && supported(base) ? base.items : [])
  const [latest, setLatest] = useState<Configuration>()
  const [pending, setPending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const adopt = useCallback((config: Configuration) => {
    writeSettingsCache('admin-user-navigation', userId, config)
    setBase(config)
    setDraft(supported(config) ? config.items : [])
    setLatest(undefined)
  }, [userId])

  if (ownerId !== userId) {
    const cached = readSettingsCache('admin-user-navigation', userId, isEditorConfiguration) as Configuration | undefined
    setOwnerId(userId)
    setBase(cached)
    setDraft(cached && supported(cached) ? cached.items : [])
    setLatest(undefined)
    setError('')
    setStatus('')
  }

  // Revalidation must not clobber edits made against the cached
  // configuration while it was in flight.
  const latestState = useRef({ base, draft, pending })
  useEffect(() => { latestState.current = { base, draft, pending } })

  useEffect(() => {
    const controller = new AbortController()
    void api<Configuration>(path, { signal: controller.signal }).then(config => {
      if (controller.signal.aborted) return
      writeSettingsCache('admin-user-navigation', userId, config)
      const current = latestState.current
      const edited = !!current.base && supported(current.base) && !sameItems(current.base.items, current.draft)
      if (!current.base || (!edited && !current.pending)) {
        adopt(config)
      } else if (config.revision !== current.base.revision || config.schemaVersion !== current.base.schemaVersion) {
        setLatest(config)
        setError('配置已更新，请查看最新顺序后再保存')
      } else {
        setBase(config)
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError(latestState.current.base ? '加载用户导航失败，当前显示上次的配置' : '加载用户导航失败，请重试')
    })
    return () => controller.abort()
  }, [attempt, userId, adopt])

  const canRestore = base?.schemaVersion === 1
  const dirty = canRestore && draft.length > 0 && !sameItems(base.items, draft)
  // The unified page owns the single router blocker (React Router only
  // consults one); this editor only reports its guard state.
  useEffect(() => {
    onGuardChange?.(dirty || pending)
  }, [dirty, pending, onGuardChange])

  function edit(items: UserMobileDestinationId[]) {
    setDraft(items)
    setStatus('')
  }

  async function save() {
    if (!base || !dirty || latest || pending || !isValidUserMobileNavigation(draft)) return
    setPending(true)
    setStatus('')
    setError('')
    try {
      adopt(await api<Configuration>(path, {
        method: 'PUT', body: jsonBody({ expectedRevision: base.revision, items: draft }),
      }))
      setStatus('用户移动端底栏已保存')
    } catch (cause) {
      const conflict = cause instanceof ApiClientError && cause.status === 409
      // A committed write can lose its response, including when the tab is offline.
      const current = (conflict ? (cause.details as { current?: Configuration } | undefined)?.current : undefined)
        ?? await api<Configuration>(path).catch(() => undefined)
      if (!conflict && current && supported(current) && sameItems(current.items, draft)) {
        adopt(current)
        setStatus('用户移动端底栏已保存')
      } else if (current && (conflict || current.revision !== base.revision ||
        current.schemaVersion !== base.schemaVersion || (supported(base) && !supported(current)))) {
        writeSettingsCache('admin-user-navigation', userId, current)
        setLatest(current)
        setError('配置已更新，请查看最新顺序后再保存')
      } else {
        setError('保存失败，草稿已保留')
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

  const modules = latest?.modules ?? base?.modules
  const readOnly = !!base && (!supported(base) || (!!latest && !supported(latest)))
  const canEdit = !!base && !readOnly && !pending
  const available = configurableUserMobileDestinations.filter(id => !draft.includes(id))
  const preview = resolveUserNavigation(draft, {
    knowledge: modules?.knowledge === true,
    downloads: modules?.downloads === true,
    nodes: modules?.nodes !== false,
    subscriptions: modules?.subscriptions !== false,
  })

  const validationError = !readOnly && draft.length < minUserMobileItems ? '请至少添加一个入口' : ''
  const retry = !base && error ? () => {
    setError('')
    setAttempt(previous => previous + 1)
  } : undefined

  const statusText = pending ? '正在保存用户移动端底栏' : status || (!base && !error ? '正在加载用户导航' : '')
  return <div className="user-settings-editor-block">
    {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
    {statusText ? <p role="status">{statusText}</p> : null}
    {retry ? <SettingsActionBar><Button type="button" onClick={retry}>重试</Button></SettingsActionBar> : null}
    {readOnly && <p role="status">{base?.schemaVersion === 1 && !latest
      ? '无法读取已保存的顺序，可以恢复默认并保存'
      : '已保存的配置需要新版管理界面，当前仅可查看'}</p>}
    {latest && <SettingsActionBar>
      <p>最新顺序：{Array.isArray(latest.items) ? latest.items.map(label).join('、') : '无法读取'}</p>
      <Button type="button" onClick={() => { adopt(latest); setError('') }}>重新载入</Button>
      {supported(latest) && <Button type="button" onClick={() => {
        setBase(latest)
        setLatest(undefined)
        setError('')
        setStatus('已采用最新版本，请确认草稿后保存')
      }}>保留草稿并采用最新版本</Button>}
    </SettingsActionBar>}
    {base && <div className="user-navigation-editor">
      <div>
        <h3>当前底栏</h3>
        {supported(base) ? <ol className="user-navigation-items">
          {draft.map((id, index) => {
            const { label, icon: Icon } = userDestinationMap[id]
            return <li key={id}>
              <span className="user-navigation-name"><Icon aria-hidden="true" size={18} />{label}</span>
              {(id === 'knowledge' || id === 'downloads') && modules?.[id] === false &&
                <small>模块停用，用户暂不可见</small>}
              {(id === 'nodes' || id === 'subscriptions') && modules?.[id] === false &&
                <small>页面已关闭，用户暂不可见</small>}
              {id === 'me' ? <small>固定末位</small> : <SettingsActionBar>
                <SettingsIconButton aria-label={`上移${label}`} disabled={!canEdit || index === 0} onClick={() => move(index, -1)}><ArrowUp aria-hidden="true" size={16} /></SettingsIconButton>
                <SettingsIconButton aria-label={`下移${label}`} disabled={!canEdit || index >= draft.length - 2} onClick={() => move(index, 1)}><ArrowDown aria-hidden="true" size={16} /></SettingsIconButton>
                <SettingsIconButton aria-label={`移除${label}`} disabled={!canEdit} onClick={() => edit(draft.filter(item => item !== id))}><X aria-hidden="true" size={16} /></SettingsIconButton>
              </SettingsActionBar>}
            </li>
          })}
        </ol> : <p>{Array.isArray(base.items) ? base.items.map(label).join('、') : '无法读取已保存的顺序'}</p>}
        {!readOnly && <>
          <h3 id={addHeadingId}>添加板块</h3>
          {draft.length >= maxUserMobileItems && <p>底栏已满，请先移除一项</p>}
          <div role="group" aria-labelledby={addHeadingId} aria-describedby={validationError ? validationId : undefined}>
            <SettingsActionBar>
              {available.map(id => <Button type="button" key={id} aria-label={`添加${userDestinationMap[id].label}`}
                disabled={!canEdit || draft.length >= maxUserMobileItems}
                onClick={() => edit([...draft.slice(0, -1), id, 'me'])}>{userDestinationMap[id].label}</Button>)}
            </SettingsActionBar>
            {validationError && <div id={validationId}><InlineMessage tone="error">{validationError}</InlineMessage></div>}
          </div>
        </>}
      </div>
      {(supported(base) || dirty) && <div>
        <h3>预览</h3>
        <UserMobileDock dock={preview.dock} preview />
      </div>}
    </div>}
    {base && canRestore && (!readOnly || !latest) && <SettingsActionBar>
      <Button variant="primary" type="button" loading={pending} disabled={!dirty || !!latest || !isValidUserMobileNavigation(draft)} onClick={() => void save()}>保存</Button>
      <Button type="button" disabled={pending} onClick={() => edit([...base.defaultItems])}>恢复默认</Button>
    </SettingsActionBar>}
  </div>
}
