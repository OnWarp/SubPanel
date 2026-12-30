import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { api, ApiClientError, peekApi, jsonBody } from '../../../app/api'
import { copyToClipboard } from '../../../app/clipboard'
import { Button } from '../../../ui/Button'
import { ConfirmDialog } from '../../../ui/ConfirmDialog'
import { EmptyState } from '../../../ui/EmptyState'
import { ErrorState } from '../../../ui/ErrorState'
import { FormField, FormGroup } from '../../../ui/FormField'
import { HintTip } from '../../../ui/HintTip'
import { Skeleton } from '../../../ui/LoadingState'
import { RowActions } from '../../../ui/RowActions'
import { Section } from '../../../ui/Section'
import { SectionTabs } from '../../../ui/SectionTabs'
import { StatusMessage } from '../../../ui/StatusMessage'
import { Switch } from '../../../ui/Switch'
import { ArrowDown, ArrowUp, Plus } from 'lucide-react'
import { OperationsFooter } from '../../admin/OperationsCard'
import {
  addPlatform,
  buildPlatformPayload,
  movePlatform,
  removePlatform,
  rendererLabel,
  updatePlatform,
  type PlatformDraft,
  type PlatformSetting as PlatformItem,
} from '../platform-settings'
import { DomainHint, Mark } from './components'
import { AddDomainDialog, NoteDialog, PlatformDialog } from './dialogs'
import { DomainDetail } from './DomainDetail'
import type { DetailRequest, DomainItem, DomainKind, DomainPayload, DomainsResponse, PlatformEditor } from './types'
import { KIND_LABEL } from './types'
import {
  asDomain,
  canBePrimary,
  canToggleEnabled,
  domainTabTo,
  errorText,
  normalizeResponse,
  platformErrorText,
  primaryIdOf,
  replaceItem,
  sortDomains,
  switchReason,
  withKind,
} from './utils'

import { useContractToast } from '../../layout-feedback/toast-contract-c1'
import { SectionAnchor } from '../../../ui/SectionAnchor'

type PlatformSettings = { platforms: PlatformItem[]; revision: number }

export function DomainSettingsSection({ showPlatforms = true, hideTitle = false, fixedKind, showRestriction = true }: { showPlatforms?: boolean; hideTitle?: boolean; fixedKind?: DomainKind; showRestriction?: boolean }) {
  const toast = useContractToast()
  const { search, pathname } = useLocation()
  const kind: DomainKind = fixedKind ?? (new URLSearchParams(search).get('domainKind') === 'subscription' ? 'subscription' : 'panel')
  const [domains, setDomains] = useState<DomainsResponse | null>(() => {
    const cached = peekApi<Parameters<typeof normalizeResponse>[0]>('/api/admin/system/domains')
    return cached ? normalizeResponse(cached) : null
  })
  const [settings, setSettings] = useState(() => peekApi<PlatformSettings>('/api/admin/system/subscription-platforms'))
  const platforms = settings?.platforms
  const [loading, setLoading] = useState(() => peekApi('/api/admin/system/domains') === undefined || (showPlatforms && peekApi('/api/admin/system/subscription-platforms') === undefined))
  const [loadError, setLoadError] = useState('')
  const [kindLock, setKindLock] = useState<DomainKind | null>(null)
  const [restrictionBusy, setRestrictionBusy] = useState(false)
  const [platformSaving, setPlatformSaving] = useState(false)
  const [platformEditor, setPlatformEditor] = useState<PlatformEditor | null>(null)
  const [pendingPlatformDelete, setPendingPlatformDelete] = useState<PlatformItem | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [noteId, setNoteId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<DomainItem | null>(null)
  const [detail, setDetail] = useState<DetailRequest | null>(null)
  const pendingFocus = useRef<string | null>(null)
  const loaded = useRef(domains !== null && (!showPlatforms || platforms !== undefined))
  const verifyAbortRef = useRef<AbortController | null>(null)

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(!loaded.current)
    setLoadError('')
    try {
      const [domainData, platformData] = await Promise.all([
        api<Parameters<typeof normalizeResponse>[0]>('/api/admin/system/domains', { signal }),
        showPlatforms ? api<PlatformSettings>('/api/admin/system/subscription-platforms', { signal }) : Promise.resolve(undefined),
      ])
      if (signal?.aborted) return
      loaded.current = true
      setDomains(normalizeResponse(domainData))
      setSettings(platformData)
    } catch (cause) {
      if (signal?.aborted) return
      const message = errorText(cause) || '无法加载域名设置'
      if (loaded.current) toast.notifyError(message)
      else setLoadError(message)
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [showPlatforms, toast])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  useLayoutEffect(() => {
    const id = pendingFocus.current
    if (!id || kindLock) return
    pendingFocus.current = null
    const node = document.getElementById(id)
    if (!(node instanceof HTMLElement) || node.matches(':disabled')) return
    node.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'nearest' })
  }, [domains, kindLock])

  useEffect(() => () => verifyAbortRef.current?.abort(), [])

  const rows = domains ? sortDomains(domains[kind].map((item) => ({ ...item, isPrimary: item.id === primaryIdOf(domains, kind) }))) : []
  const active = detail && domains ? domains[detail.kind].find((item) => item.id === detail.id) ?? null : null
  const noteItem = noteId && domains ? domains[kind].find((item) => item.id === noteId) ?? null : null
  const platformEditingItem = platformEditor?.mode === 'edit' && platforms
    ? platforms.find((entry) => entry.platform === platformEditor.platform) ?? null
    : null
  const busy = kindLock !== null

  const showDetail = (nextKind: DomainKind, id: string, refresh = false) => {
    setDetail((current) => {
      if (current?.kind === nextKind && current.id === id) {
        return refresh ? { kind: nextKind, id, nonce: current.nonce + 1, autoStart: true } : current
      }
      return { kind: nextKind, id, nonce: refresh ? 1 : 0, autoStart: refresh }
    })
  }

  const reloadDomains = async () => {
    const data = await api<Parameters<typeof normalizeResponse>[0]>('/api/admin/system/domains')
    setDomains(normalizeResponse(data))
  }

  const setPrimary = async (item: DomainItem) => {
    if (!domains || item.isPrimary || !canBePrimary(item) || busy) return
    const previousItems = domains[kind]
    const previousPrimary = primaryIdOf(domains, kind)
    pendingFocus.current = `domain-primary-${item.id}`
    const operation = `distribution-domain-primary-${item.id}`
    setKindLock(kind)
    toast.start(operation, '更新主链接中')
    setDomains((current) => current ? withKind(current, kind, current[kind].map((entry) => ({ ...entry, isPrimary: entry.id === item.id })), item.id) : current)
    try {
      const result = await api<{ domain?: DomainPayload }>(`/api/admin/system/domains/${kind}/${item.id}/primary`, { method: 'POST', body: jsonBody({}) })
      setDomains((current) => {
        if (!current) return current
        const domain = result.domain ? asDomain(result.domain, kind, item.id, item) : null
        const next = domain ?? { ...item, isPrimary: true }
        const items = replaceItem(current[kind], { ...next, isPrimary: true }).map((entry) => ({ ...entry, isPrimary: entry.id === item.id }))
        return withKind(current, kind, items, item.id)
      })
      toast.succeed(operation, '主链接已更新')
    } catch (cause) {
      setDomains((current) => current ? withKind(current, kind, previousItems, previousPrimary) : current)
      toast.fail(operation, errorText(cause) || '无法更新域名')
    } finally {
      setKindLock(null)
    }
  }

  const setEnabled = async (item: DomainItem, enabled: boolean) => {
    if (!domains || busy || !canToggleEnabled(item)) return
    const previousItems = domains[kind]
    const previousPrimary = primaryIdOf(domains, kind)
    pendingFocus.current = `domain-enabled-${item.id}`
    const operation = `distribution-domain-enabled-${item.id}`
    setKindLock(kind)
    toast.start(operation, '更新域名中')
    setDomains((current) => current ? withKind(current, kind, current[kind].map((entry) => entry.id === item.id ? { ...entry, enabled } : entry), primaryIdOf(current, kind)) : current)
    try {
      const result = await api<{ domain?: DomainPayload; warning?: string }>(`/api/admin/system/domains/${kind}/${item.id}`, { method: 'PATCH', body: jsonBody({ enabled }) })
      setDomains((current) => {
        if (!current) return current
        const primaryId = primaryIdOf(current, kind)
        const domain = result.domain ? asDomain(result.domain, kind, primaryId, { ...item, enabled }) : null
        const next = domain ?? { ...item, enabled }
        return withKind(current, kind, replaceItem(current[kind], { ...next, isPrimary: next.id === primaryId }), primaryId)
      })
      const clientsMustUpdate = !enabled && (kind === 'subscription' || result.warning === 'SUBSCRIPTION_CLIENTS_MAY_NEED_UPDATE')
      toast.succeed(operation, enabled ? '域名已启用' : clientsMustUpdate ? '域名已停用，客户端可能需要更新订阅地址' : '域名已停用')
    } catch (cause) {
      setDomains((current) => current ? withKind(current, kind, previousItems, previousPrimary) : current)
      toast.fail(operation, errorText(cause) || '无法更新域名')
    } finally {
      setKindLock(null)
    }
  }

  const saveNote = async (item: DomainItem, note: string): Promise<string | null> => {
    const operation = `distribution-domain-note-${item.id}`
    setKindLock(kind)
    toast.start(operation, '保存备注中')
    try {
      const result = await api<{ domain?: DomainPayload }>(`/api/admin/system/domains/${kind}/${item.id}`, { method: 'PATCH', body: jsonBody({ note }) })
      setDomains((current) => {
        if (!current) return current
        const primaryId = primaryIdOf(current, kind)
        const domain = result.domain ? asDomain(result.domain, kind, primaryId, { ...item, note }) : null
        const next = domain ?? { ...item, note }
        return withKind(current, kind, replaceItem(current[kind], { ...next, isPrimary: next.id === primaryId }), primaryId)
      })
      setNoteId(null)
      toast.succeed(operation, '备注已保存')
      return null
    } catch (cause) {
      const message = errorText(cause) || '保存备注失败'
      toast.fail(operation, message)
      return message
    } finally {
      setKindLock(null)
    }
  }

  const deleteInFlight = useRef(false)
  const removeDomain = async (item: DomainItem | null = pendingDelete) => {
    if (busy || deleteInFlight.current || !item || item.isPrimary) return
    deleteInFlight.current = true
    const operation = `distribution-domain-delete-${item.id}`
    setKindLock(kind)
    toast.start(operation, '删除域名中')
    try {
      await api(`/api/admin/system/domains/${kind}/${item.id}`, { method: 'DELETE' })
      setDomains((current) => {
        if (!current) return current
        const primaryId = primaryIdOf(current, kind)
        return withKind(current, kind, current[kind].filter((entry) => entry.id !== item.id), primaryId === item.id ? null : primaryId)
      })
      if (detail?.id === item.id) setDetail(null)
      setPendingDelete(null)
      toast.succeed(operation, '域名已删除')
    } catch (cause) {
      const retry = cause instanceof ApiClientError && cause.status === 429
        ? { retry: () => { void removeDomain(item) } }
        : undefined
      toast.fail(operation, errorText(cause) || '无法删除域名', retry)
    } finally {
      deleteInFlight.current = false
      setKindLock(null)
    }
  }

  const addDomain = async (hostname: string, note: string) => {
    const body: { hostname: string; note?: string } = { hostname }
    if (note) body.note = note
    const result = await api<{ domain?: DomainPayload }>(`/api/admin/system/domains/${kind}`, { method: 'POST', body: jsonBody(body) })
    const created = result.domain ? asDomain(result.domain, kind, null) : null
    if (created) {
      setDomains((current) => {
        if (!current) return current
        const primaryId = primaryIdOf(current, kind)
        const domain = asDomain(result.domain ?? {}, kind, primaryId)
        if (!domain) return current
        return withKind(current, kind, replaceItem(current[kind], domain), primaryId)
      })
      showDetail(kind, created.id)
    } else {
      await reloadDomains()
    }
  }

  const copyLink = async (item: DomainItem) => {
    const operation = `distribution-copy-link-${item.id}`
    toast.start(operation, '复制中')
    try {
      await copyToClipboard(`https://${item.hostname}`)
      toast.succeed(operation, '链接已复制')
    } catch {
      toast.fail(operation, '无法复制链接')
    }
  }

  const commitPlatforms = async (next: PlatformItem[], success = '平台设置已保存'): Promise<string | null> => {
    if (!settings) return '平台设置尚未加载'
    const operation = 'distribution-platform-save'
    setSettings({ ...settings, platforms: next })
    setPlatformSaving(true)
    toast.start(operation, '保存平台设置中')
    try {
      const result = await api<PlatformSettings>('/api/admin/system/subscription-platforms', {
        method: 'PUT',
        body: jsonBody({ ...buildPlatformPayload(next), expectedRevision: settings.revision }),
      })
      setSettings(result)
      toast.succeed(operation, success)
      return null
    } catch (cause) {
      setSettings(settings)
      const text = platformErrorText(cause)
      toast.fail(operation, text)
      return text
    } finally {
      setPlatformSaving(false)
    }
  }

  const movePlatformRow = (index: number, direction: -1 | 1) => {
    if (!platforms || platformSaving) return
    void commitPlatforms(movePlatform(platforms, index, direction))
  }

  const togglePlatform = (key: string, enabled: boolean) => {
    if (!platforms || platformSaving) return
    void commitPlatforms(platforms.map((entry) => entry.platform === key ? { ...entry, enabled } : entry))
  }

  const savePlatformEditor = async (draft: PlatformDraft, originalKey?: string): Promise<string | null> => {
    if (!settings) return '平台设置尚未加载'
    const next = originalKey ? updatePlatform(settings.platforms, originalKey, draft) : addPlatform(settings.platforms, draft)
    return commitPlatforms(next)
  }

  const removePlatformRow = async () => {
    if (!pendingPlatformDelete || !platforms || platformSaving) return
    const message = await commitPlatforms(removePlatform(platforms, pendingPlatformDelete.platform), '平台已删除')
    if (!message) setPendingPlatformDelete(null)
  }

  const toggleRestriction = async (enabled: boolean) => {
    if (restrictionBusy) return
    const previous = domains?.restrictionEnabled ?? false
    const operation = 'distribution-restriction-save'
    setRestrictionBusy(true)
    toast.start(operation, '保存域名限制中')
    setDomains((current) => current ? { ...current, restrictionEnabled: enabled } : current)
    try {
      const result = await api<{ enabled?: boolean }>('/api/admin/system/domain-restriction', { method: 'PUT', body: jsonBody({ enabled }) })
      const next = typeof result.enabled === 'boolean' ? result.enabled : enabled
      setDomains((current) => current ? { ...current, restrictionEnabled: next } : current)
      toast.succeed(operation, next ? '域名限制已开启' : '域名限制已关闭')
    } catch (cause) {
      setDomains((current) => current ? { ...current, restrictionEnabled: previous } : current)
      toast.fail(operation, errorText(cause) || '保存域名限制开关失败')
    } finally {
      setRestrictionBusy(false)
    }
  }

  return (<>
    <SectionAnchor query={kind === 'panel' ? 'siteTab=domains' : 'distributionTab=domains'}>
    <Section title={hideTitle ? undefined : fixedKind ? KIND_LABEL[kind] : '域名管理'} filters={
      <DomainHint label={kind === 'panel' ? '面板域名用途说明' : '订阅域名用途说明'}>
        {kind === 'panel' ? '主链接用于邀请链接等面板绝对链接' : '订阅链接使用主订阅域名生成，备用域名不会出现在任何链接里。停用旧域名前，客户端可能需要更新订阅地址'}
      </DomainHint>
    } actions={fixedKind ? undefined : (
      <SectionTabs label="域名用途" variant="detail" activeTo={domainTabTo(kind, search, pathname)} tabs={[
        { to: domainTabTo('panel', search, pathname), label: '面板域名' },
        { to: domainTabTo('subscription', search, pathname), label: '订阅域名' },
      ]} />
    )}>
      {domains && showRestriction ? (
        <FormGroup id="sys-domain-restriction-title" title="访问限制">
          <FormField label="域名限制">
            <span className="sys-domain-restriction">
              <Switch checked={domains.restrictionEnabled} disabled={restrictionBusy} ariaLabel="域名限制" onChange={(enabled) => { toggleRestriction(enabled).catch(() => undefined) }} />
              <DomainHint label="域名限制说明">开启后，面板只接受已启用的面板域名访问，订阅只接受已启用的订阅域名访问；某一类没有已启用的域名时，该类不做限制，不会把任何人锁在门外</DomainHint>
            </span>
          </FormField>
        </FormGroup>
      ) : null}

      <section className="sys-domain-panel" aria-label={KIND_LABEL[kind]}>
        <div className="sys-domain-panel-head">
          <Button variant="primary" type="button" disabled={busy} onClick={() => setAddOpen(true)}><Plus aria-hidden="true" size={16} />{kind === 'panel' ? '添加域名' : '添加'}</Button>
        </div>
        {loading && !domains ? (
          <div className="sys-domain-skeleton" role="status" aria-label="正在加载域名">
            <Skeleton /><Skeleton /><Skeleton />
          </div>
        ) : null}
        {!loading && loadError && !domains ? <ErrorState message={loadError} onRetry={() => { load().catch(() => undefined) }} /> : null}
        {domains && rows.length === 0 ? <EmptyState title="暂无域名" /> : null}
        {domains && rows.length > 0 ? (
          <div role="radiogroup" aria-label={`${KIND_LABEL[kind]}主链接`} aria-busy={busy || undefined}>
            <ul className="sys-domain-rows">
              {rows.map((item) => {
                const reason = switchReason(item)
                const eligible = canBePrimary(item)
                return (
                  <li className={`sys-domain-row${item.isPrimary ? ' sys-domain-row-primary' : ''}`} key={item.id} aria-busy={busy || undefined}>
                    <div className="sys-domain-identity">
                      <strong className="sys-domain-host">{item.hostname}</strong>
                      <Mark status={item.verificationStatus} />
                      {item.note ? <span className="sys-domain-note-text">{item.note}</span> : null}
                    </div>
                    <div className="sys-domain-controls">
                      <label className="sys-domain-primary-choice">
                        <input
                          id={`domain-primary-${item.id}`}
                          type="radio"
                          name={`domain-primary-${kind}`}
                          value={item.id}
                          checked={item.isPrimary}
                          disabled={busy || !eligible}
                          aria-label={eligible ? `${item.hostname} 主链接` : `${item.hostname} 主链接，需先验证并启用`}
                          onChange={() => { setPrimary(item).catch(() => undefined) }}
                        />
                        <span>主链接</span>
                      </label>
                      <span className="sys-domain-switch">
                        <Switch
                          id={`domain-enabled-${item.id}`}
                          checked={item.enabled}
                          disabled={busy || !canToggleEnabled(item)}
                          ariaLabel={reason ? `${item.hostname} 启用，${reason}` : `${item.hostname} 启用`}
                          onChange={(enabled) => { setEnabled(item, enabled).catch(() => undefined) }}
                        />
                      </span>
                      <span className="sys-domain-menu">
                        <RowActions label={`${item.hostname} 更多操作`} actions={[
                          { label: '复制链接', disabled: busy, onClick: () => { copyLink(item).catch(() => undefined) } },
                          { label: '编辑备注', disabled: busy, onClick: () => setNoteId(item.id) },
                          { label: '重新验证', disabled: busy, onClick: () => showDetail(kind, item.id, true) },
                          { label: '查看详情', disabled: busy, onClick: () => showDetail(kind, item.id) },
                          {
                            label: '删除',
                            danger: true,
                            disabled: busy || item.isPrimary,
                            accessibleLabel: item.isPrimary ? `删除 ${item.hostname}，主链接不能删除，请先切换主链接` : `删除 ${item.hostname}`,
                            onClick: () => { if (!item.isPrimary) setPendingDelete(item) },
                          },
                        ]} />
                      </span>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null}
        {domains ? <OperationsFooter total={rows.length} unit="个域名" /> : null}
      </section>
    </Section>
    </SectionAnchor>
      {showPlatforms ? (
        <SectionAnchor query="distributionTab=platforms">
        <Section title="订阅平台展示" actions={<HintTip text="关闭的平台不会出现在用户的订阅页与首页入口中，订阅内容生成不受影响；渲染器决定该平台链接返回的客户端格式" />}>
          {platforms ? (
            <>
              <ul className="dom-platform-list">
                {platforms.map((entry, index) => (
                  <li className="dom-platform-row" key={entry.platform}>
                    <span className="dom-platform-name">
                      <strong>{entry.displayName}</strong>
                      <span>{entry.platform}</span>
                      <span className="dom-platform-renderer">{rendererLabel(entry.renderer)}</span>
                    </span>
                    <span className="dom-platform-actions">
                      <button className="icon-button" type="button" aria-label={`上移 ${entry.displayName}`} disabled={platformSaving || index === 0} onClick={() => movePlatformRow(index, -1)}><ArrowUp aria-hidden="true" size={16} /></button>
                      <button className="icon-button" type="button" aria-label={`下移 ${entry.displayName}`} disabled={platformSaving || index === platforms.length - 1} onClick={() => movePlatformRow(index, 1)}><ArrowDown aria-hidden="true" size={16} /></button>
                      <Switch checked={entry.enabled} disabled={platformSaving} ariaLabel={`${entry.displayName} 展示`} onChange={(enabled) => togglePlatform(entry.platform, enabled)} />
                      <RowActions label={`${entry.displayName} 更多操作`} actions={[
                        { label: '编辑', disabled: platformSaving, onClick: () => setPlatformEditor({ mode: 'edit', platform: entry.platform }) },
                        { label: '删除', danger: true, disabled: platformSaving, onClick: () => { setPendingPlatformDelete(entry) } },
                      ]} />
                    </span>
                  </li>
                ))}
              </ul>
              <div className="dom-platform-add">
                <button className="button secondary" type="button" disabled={platformSaving} onClick={() => setPlatformEditor({ mode: 'add' })}>
                  <Plus aria-hidden="true" size={16} />添加
                </button>
              </div>
            </>
          ) : loadError ? (
            <StatusMessage tone="error">{loadError}</StatusMessage>
          ) : <Skeleton />}
        </Section>
        </SectionAnchor>
      ) : null}

      <AddDomainDialog open={addOpen} kind={kind} onClose={() => setAddOpen(false)} onAdd={addDomain} />
      <PlatformDialog
        key={platformEditor ? `${platformEditor.mode}:${platformEditor.mode === 'edit' ? platformEditor.platform : 'new'}` : 'platform-closed'}
        open={platformEditor !== null}
        item={platformEditingItem}
        platforms={platforms ?? []}
        onClose={() => setPlatformEditor(null)}
        onSave={savePlatformEditor}
      />
      <ConfirmDialog
        open={pendingPlatformDelete !== null}
        title="删除平台"
        description={pendingPlatformDelete ? `删除 ${pendingPlatformDelete.displayName} 后，该平台的订阅链接将不可用` : ''}
        confirmLabel="删除"
        danger
        busy={platformSaving}
        appearance="content"
        onClose={() => { if (!platformSaving) { setPendingPlatformDelete(null) } }}
        onConfirm={() => { removePlatformRow().catch(() => undefined) }}
      >
      </ConfirmDialog>
      <NoteDialog item={noteItem} busy={busy} onClose={() => setNoteId(null)} onSave={saveNote} />
      <DomainDetail
        key={detail ? `${detail.id}:${detail.nonce}` : undefined}
        item={active}
        request={active ? detail : null}
        onClose={() => { verifyAbortRef.current?.abort(); setDetail(null) }}
        onFailure={reloadDomains}
        verifyAbortRef={verifyAbortRef}
        onVerified={(domain) => {
          setDomains((current) => {
            if (!current || !detail) return current
            const primaryId = domain.isPrimary ? domain.id : primaryIdOf(current, detail.kind)
            const items = replaceItem(current[detail.kind], { ...domain, isPrimary: domain.id === primaryId })
              .map((entry) => ({ ...entry, isPrimary: entry.id === primaryId }))
            return withKind(current, detail.kind, items, primaryId)
          })
        }}
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除域名"
        description={pendingDelete ? `删除 ${pendingDelete.hostname} 后，使用该域名的旧链接将停止服务。不会删除 Cloudflare 上的 DNS 或域名绑定` : ''}
        confirmLabel="删除"
        danger
        busy={busy}
        appearance="content"
        onClose={() => {
          if (!busy && pendingDelete) {
            toast.dismiss(`distribution-domain-delete-${pendingDelete.id}`)
            setPendingDelete(null)
          }
        }}
        onConfirm={() => { removeDomain().catch(() => undefined) }}
      >
      </ConfirmDialog>
  </>)
}
