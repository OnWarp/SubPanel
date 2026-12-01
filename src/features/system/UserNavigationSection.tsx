import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router-dom'
import { configurableUserMobileDestinations, isValidUserMobileNavigation, maxUserMobileItems, minUserMobileItems,
  type UserMobileDestinationId } from '../../../shared/user-mobile-navigation'
import { api, ApiClientError, jsonBody } from '../../app/api'
import { resolveUserNavigation, userDestinationMap } from '../../app/user-destinations'
import { UserMobileDock } from '../../app/UserMobileDock'
import { Dialog } from '../../ui/Dialog'
import { Section } from '../../ui/Section'
import './user-navigation.css'

const path = '/api/admin/system/user-navigation'

type Configuration = {
  schemaVersion: number
  revision: number
  items: unknown
  defaultItems: UserMobileDestinationId[]
  modules: { knowledge: boolean; downloads: boolean | null }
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

export function UserNavigationSection() {
  const [base, setBase] = useState<Configuration>()
  const [draft, setDraft] = useState<UserMobileDestinationId[]>([])
  const [latest, setLatest] = useState<Configuration>()
  const [pending, setPending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const adopt = (config: Configuration) => {
    setBase(config)
    setDraft(supported(config) ? config.items : [])
    setLatest(undefined)
  }

  useEffect(() => {
    const controller = new AbortController()
    void api<Configuration>(path, { signal: controller.signal }).then(config => {
      if (!controller.signal.aborted) adopt(config)
    }).catch(() => {
      if (!controller.signal.aborted) setError('加载用户导航失败，请重试')
    })
    return () => controller.abort()
  }, [attempt])

  const canRestore = base?.schemaVersion === 1
  const dirty = canRestore && draft.length > 0 && !sameItems(base.items, draft)
  const blocker = useBlocker(dirty || pending)
  useBeforeUnload(event => {
    if (dirty || pending) {
      event.preventDefault()
      event.returnValue = ''
    }
  })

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
  const preview = resolveUserNavigation(draft, { knowledge: modules?.knowledge === true, downloads: modules?.downloads === true })

  return <Section title="用户移动端底栏">
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
    {!base && (error
      ? <button className="button" type="button" onClick={() => { setError(''); setAttempt(attempt + 1) }}>重试</button>
      : <p role="status">正在加载用户导航</p>)}
    {readOnly && <p role="status">{base?.schemaVersion === 1 && !latest
      ? '无法读取已保存的顺序，可以恢复默认并保存'
      : '已保存的配置需要新版管理界面，当前仅可查看'}</p>}
    {latest && <div className="user-navigation-actions">
      <p>最新顺序（版本 {latest.revision}）{Array.isArray(latest.items) ? latest.items.map(label).join('、') : '无法读取'}</p>
      <button className="button" type="button" onClick={() => { adopt(latest); setError('') }}>重新载入</button>
      {supported(latest) && <button className="button" type="button" onClick={() => {
        setBase(latest)
        setLatest(undefined)
        setError('')
        setStatus('已采用最新版本，请确认草稿后保存')
      }}>保留草稿并采用最新版本</button>}
    </div>}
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
              {id === 'me' ? <small>固定末位</small> : <div className="user-navigation-actions">
                <button className="icon-button" aria-label={`上移${label}`} type="button" disabled={!canEdit || index === 0} onClick={() => move(index, -1)}><ArrowUp size={16} /></button>
                <button className="icon-button" aria-label={`下移${label}`} type="button" disabled={!canEdit || index >= draft.length - 2} onClick={() => move(index, 1)}><ArrowDown size={16} /></button>
                <button className="icon-button" aria-label={`移除${label}`} type="button" disabled={!canEdit} onClick={() => edit(draft.filter(item => item !== id))}><X size={16} /></button>
              </div>}
            </li>
          })}
        </ol> : <p>{Array.isArray(base.items) ? base.items.map(label).join('、') : '无法读取已保存的顺序'}</p>}
        {!readOnly && <>
          <h3>添加板块</h3>
          {draft.length >= maxUserMobileItems && <p>底栏已满，请先移除一项</p>}
          <div className="user-navigation-actions">
            {available.map(id => <button className="button" type="button" key={id} aria-label={`添加${userDestinationMap[id].label}`}
              disabled={!canEdit || draft.length >= maxUserMobileItems}
              onClick={() => edit([...draft.slice(0, -1), id, 'me'])}>{userDestinationMap[id].label}</button>)}
          </div>
          {draft.length < minUserMobileItems && <p>请至少添加一个入口</p>}
        </>}
      </div>
      {(supported(base) || dirty) && <div>
        <h3>预览</h3>
        <UserMobileDock dock={preview.dock} preview />
      </div>}
    </div>}
    {base && canRestore && (!readOnly || !latest) && <div className="user-navigation-actions">
      <button className="button primary" type="button" disabled={pending || !dirty || !!latest || !isValidUserMobileNavigation(draft)} onClick={() => void save()}>保存</button>
      <button className="button" type="button" disabled={pending} onClick={() => edit([...base.defaultItems])}>恢复默认</button>
    </div>}
    <Dialog open={blocker.state === 'blocked'} title="离开用户导航设置？"
      onClose={() => blocker.reset?.()}>
      <p>未保存的草稿将丢失</p>
      <div className="user-navigation-actions">
        <button className="button primary" type="button" onClick={() => blocker.reset?.()}>继续编辑</button>
        <button className="button" type="button" onClick={() => blocker.proceed?.()}>离开</button>
      </div>
    </Dialog>
  </Section>
}
