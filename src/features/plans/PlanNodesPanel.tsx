import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, jsonBody, type CatalogResponse, type RegionLabel, type RenameRule } from '../../app/api'
import { Button } from '../../ui/Button'
import { Checkbox, FormSelect } from '../../ui/Controls'
import { Dialog } from '../../ui/Dialog'
import { ErrorState } from '../../ui/ErrorState'
import { FilterBar } from '../../ui/FilterBar'
import { SearchInput } from '../../ui/SearchInput'
import { Section } from '../../ui/Section'
import { StatusBadge } from '../../ui/StatusBadge'
import { StatusMessage } from '../../ui/StatusMessage'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import {
  REGION_OPTIONS, RenameRuleEditor, cleanRenameRule, emptyRenameRule, regionLabelText,
} from '../catalog/node-rules'
import { errorText } from './model'

type Relation = 'included' | 'excluded'

type PlanNodeSummary = {
  nodeId: string
  displayName: string
  originalName: string | null
  protocol: string
  regionLabel: RegionLabel | null
  sourceIds: string[]
  enabled: boolean
  relation: Relation | null
  origin: 'manual' | 'backfill' | 'auto' | null
}

type SourceRule = {
  sourceId: string
  sourceName: string | null
  autoInclude: boolean
  regions: RegionLabel[] | null
}

type PlanNodesResult = {
  planId: string
  planName: string
  mode: 'members' | 'legacy-groups'
  members: PlanNodeSummary[]
  sourceRules: SourceRule[]
  outboundRename: RenameRule | null
  legacyGroupIds: string[]
}

const originLabels = { manual: '手动', backfill: '迁移', auto: '自动纳入' } as const

function NodeMeta({ node, sourceNames }: { node: PlanNodeSummary; sourceNames: Map<string, string> }) {
  const sources = node.sourceIds.map((id) => sourceNames.get(id) ?? '未知来源').join('、')
  return (
    <span className="plan-node-meta">
      <StatusBadge tone="muted" size="xs">{regionLabelText(node.regionLabel)}</StatusBadge>
      <span>{node.protocol}</span>
      {sources ? <span>{sources}</span> : null}
      {!node.enabled ? <span>已停用</span> : null}
      {node.originalName && node.originalName !== node.displayName ? <span>原始名 {node.originalName}</span> : null}
    </span>
  )
}

export function PlanNodesPanel({ planId, planName, onChanged }: {
  planId: string
  planName: string
  onChanged?: () => void
}) {
  const toast = useToast()
  const [data, setData] = useState<PlanNodesResult | null>(null)
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [picking, setPicking] = useState(false)
  const [rulesDraft, setRulesDraft] = useState<SourceRule[] | null>(null)
  const [renameDraft, setRenameDraft] = useState<RenameRule | null>(null)

  const load = useCallback(async () => {
    try {
      const [result, nextCatalog] = await Promise.all([
        api<PlanNodesResult>(`/api/admin/plan-definitions/${encodeURIComponent(planId)}/nodes`),
        api<CatalogResponse>('/api/admin/catalog'),
      ])
      setData(result)
      setCatalog(nextCatalog)
      setRulesDraft(null)
      setRenameDraft(null)
      setError('')
    } catch (cause) {
      setError(errorText(cause, '加载套餐节点失败'))
    }
  }, [planId])

  useEffect(() => { void load() }, [load])

  const sourceNames = useMemo(
    () => new Map((catalog?.sources ?? []).map((source) => [source.id, source.name])),
    [catalog],
  )
  const included = useMemo(() => data?.members.filter((node) => node.relation === 'included') ?? [], [data])
  const excluded = useMemo(() => data?.members.filter((node) => node.relation === 'excluded') ?? [], [data])
  const grouped = useMemo(() => {
    const groups = new Map<string, PlanNodeSummary[]>()
    for (const node of included) {
      const key = node.sourceIds[0] ?? ''
      groups.set(key, [...(groups.get(key) ?? []), node])
    }
    return [...groups.entries()].sort((left, right) =>
      (sourceNames.get(left[0]) ?? '手工节点').localeCompare(sourceNames.get(right[0]) ?? '手工节点', 'zh-Hans'))
  }, [included, sourceNames])

  const applyResult = (result: PlanNodesResult, message: string) => {
    setData(result)
    setRulesDraft(null)
    setRenameDraft(null)
    toast.notify(message)
    onChanged?.()
  }

  const setRelation = async (node: PlanNodeSummary, relation: Relation | 'cleared') => {
    if (busy) return
    setBusy(node.nodeId)
    try {
      const body = relation === 'included' ? { includedNodeIds: [node.nodeId] }
        : relation === 'excluded' ? { excludedNodeIds: [node.nodeId] }
          : { clearedNodeIds: [node.nodeId] }
      const result = await api<PlanNodesResult>(`/api/admin/plan-definitions/${encodeURIComponent(planId)}/nodes`, {
        method: 'PUT', body: jsonBody(body),
      })
      applyResult(result, relation === 'included' ? `已纳入「${node.displayName}」`
        : relation === 'excluded' ? `已排除「${node.displayName}」` : `已移除「${node.displayName}」`)
    } catch (cause) {
      toast.notifyError(errorText(cause, '更新节点失败'))
    } finally {
      setBusy('')
    }
  }

  const backfill = async () => {
    if (busy) return
    setBusy('backfill')
    try {
      await api('/api/admin/plan-nodes/backfill', { method: 'POST', body: jsonBody({}) })
      await load()
      toast.notify('已把现有节点同步到套餐')
      onChanged?.()
    } catch (cause) {
      toast.notifyError(errorText(cause, '同步现有节点失败'))
    } finally {
      setBusy('')
    }
  }

  const rules = rulesDraft ?? data?.sourceRules ?? []
  const rulesDirty = rulesDraft !== null
    && JSON.stringify(rulesDraft) !== JSON.stringify(data?.sourceRules ?? [])
  const ruleFor = (sourceId: string) => rules.find((rule) => rule.sourceId === sourceId)
  const setRule = (sourceId: string, patch: Partial<SourceRule>) => {
    const current = ruleFor(sourceId)
    const next = current
      ? rules.map((rule) => rule.sourceId === sourceId ? { ...rule, ...patch } : rule)
      : [...rules, {
        sourceId, sourceName: sourceNames.get(sourceId) ?? null, autoInclude: false, regions: null, ...patch,
      }]
    setRulesDraft(next)
  }
  const saveRules = async () => {
    if (busy) return
    setBusy('rules')
    try {
      const result = await api<PlanNodesResult>(`/api/admin/plan-definitions/${encodeURIComponent(planId)}/source-rules`, {
        method: 'PUT',
        body: jsonBody({
          rules: rules.filter((rule) => rule.autoInclude).map((rule) => ({
            sourceId: rule.sourceId,
            autoInclude: true,
            ...(rule.regions?.length ? { regions: rule.regions } : {}),
          })),
        }),
      })
      applyResult(result, '纳入规则已保存')
    } catch (cause) {
      toast.notifyError(errorText(cause, '保存纳入规则失败'))
    } finally {
      setBusy('')
    }
  }

  const rename = renameDraft ?? data?.outboundRename ?? emptyRenameRule()
  const renameDirty = renameDraft !== null
    && JSON.stringify(cleanRenameRule(renameDraft)) !== JSON.stringify(data?.outboundRename ?? null)
  const saveRename = async () => {
    if (busy) return
    setBusy('rename')
    try {
      const result = await api<PlanNodesResult>(`/api/admin/plan-definitions/${encodeURIComponent(planId)}/outbound-rename`, {
        method: 'PUT', body: jsonBody({ rename: cleanRenameRule(rename) }),
      })
      applyResult(result, '出站重命名已保存')
    } catch (cause) {
      toast.notifyError(errorText(cause, '保存出站重命名失败'))
    } finally {
      setBusy('')
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />
  if (!data) return <p role="status">正在加载套餐节点</p>

  return (
    <div className="form-stack plan-nodes-panel">
      {data.mode === 'legacy-groups' ? (
        <div className="form-stack">
          <StatusMessage tone="warning">这个套餐还没有直含节点，当前仍按旧配置分发</StatusMessage>
          <div className="dialog-inline-actions">
            <Button variant="secondary" type="button" disabled={busy !== ''} onClick={() => void backfill()}>
              {busy === 'backfill' ? '同步中' : '同步现有节点到套餐'}
            </Button>
          </div>
        </div>
      ) : null}

      <Section
        title={`包含节点（${included.length}）`}
        actions={<Button variant="primary" type="button" onClick={() => setPicking(true)}>选节点</Button>}
      >
        {grouped.length === 0 ? <p className="dialog-note">暂无包含节点，点「选节点」按地区或来源添加</p> : grouped.map(([sourceId, nodes]) => (
          <div key={sourceId || 'manual'} className="plan-node-group">
            <h3>{sourceNames.get(sourceId) ?? '手工节点'} · {nodes.length} 个</h3>
            <ul className="plan-node-list">
              {nodes.map((node) => (
                <li key={node.nodeId}>
                  <span className="plan-node-main">
                    <strong>{node.displayName}</strong>
                    <NodeMeta node={node} sourceNames={sourceNames} />
                  </span>
                  {node.origin ? <StatusBadge tone="muted" size="xs">{originLabels[node.origin]}</StatusBadge> : null}
                  <span className="plan-node-actions">
                    <button className="button secondary" type="button" disabled={busy !== ''}
                      onClick={() => void setRelation(node, 'excluded')}>排除</button>
                    <button className="button secondary" type="button" disabled={busy !== ''}
                      onClick={() => void setRelation(node, 'cleared')}>移除</button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {excluded.length ? (
          <div className="plan-node-group">
            <h3>已排除 · {excluded.length} 个</h3>
            <ul className="plan-node-list">
              {excluded.map((node) => (
                <li key={node.nodeId}>
                  <span className="plan-node-main">
                    <strong>{node.displayName}</strong>
                    <NodeMeta node={node} sourceNames={sourceNames} />
                  </span>
                  <span className="plan-node-actions">
                    <button className="button secondary" type="button" disabled={busy !== ''}
                      onClick={() => void setRelation(node, 'included')}>恢复纳入</button>
                    <button className="button secondary" type="button" disabled={busy !== ''}
                      onClick={() => void setRelation(node, 'cleared')}>清除排除</button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Section>

      <Section title="来源自动纳入">
        <p className="dialog-note">开启后，该来源同步到的新节点会自动加入这个套餐，可再按地区限定；逐节点排除始终优先</p>
        <ul className="plan-source-rules">
          {(catalog?.sources ?? []).map((source) => {
            const rule = ruleFor(source.id)
            const enabled = rule?.autoInclude ?? false
            const regions = rule?.regions ?? null
            return (
              <li key={source.id}>
                <span className="plan-node-main">
                  <strong>{source.name}</strong>
                  <span className="plan-node-meta"><span>{source.enabled ? '启用' : '已停用'}</span></span>
                </span>
                <Switch label="自动纳入" ariaLabel={`${source.name} 自动纳入`} checked={enabled}
                  onChange={(checked) => setRule(source.id, { autoInclude: checked })} />
                {enabled ? (
                  <span className="plan-region-chips" aria-label={`${source.name} 地区限定`}>
                    <label className="choice-row">
                      <Checkbox type="checkbox" aria-label={`${source.name} 全部地区`} checked={regions === null}
                        onChange={() => setRule(source.id, { regions: null })} />
                      <span>全部地区</span>
                    </label>
                    {REGION_OPTIONS.map((option) => (
                      <label key={option.value} className="choice-row">
                        <Checkbox type="checkbox" aria-label={`${source.name} ${option.label}`}
                          checked={regions?.includes(option.value) ?? false}
                          onChange={(event) => {
                            const current = new Set(regions ?? [])
                            if (event.currentTarget.checked) current.add(option.value)
                            else current.delete(option.value)
                            setRule(source.id, { regions: current.size ? [...current] : null })
                          }} />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </span>
                ) : null}
              </li>
            )
          })}
        </ul>
        {(catalog?.sources ?? []).length === 0 ? <p className="dialog-note">暂无来源</p> : null}
        <div className="dialog-inline-actions">
          <button className="button primary" type="button" disabled={!rulesDirty || busy !== ''} onClick={() => void saveRules()}>
            {busy === 'rules' ? '保存中' : '保存纳入规则'}
          </button>
          {rulesDirty ? (
            <button className="button secondary" type="button" disabled={busy !== ''} onClick={() => setRulesDraft(null)}>撤销修改</button>
          ) : null}
        </div>
      </Section>

      <Section title="出站重命名">
        <p className="dialog-note">订阅生成时改名，不改节点库里的名称</p>
        <RenameRuleEditor
          label="出站重命名"
          rule={rename}
          onChange={setRenameDraft}
          previewNames={included.map((node) => node.displayName)}
          context={{ plan: planName }}
          prefixHint="可用 {plan} 代表套餐名，如 {plan} · "
        />
        <div className="dialog-inline-actions">
          <button className="button primary" type="button" disabled={!renameDirty || busy !== ''} onClick={() => void saveRename()}>
            {busy === 'rename' ? '保存中' : '保存出站重命名'}
          </button>
          {renameDirty ? (
            <button className="button secondary" type="button" disabled={busy !== ''} onClick={() => setRenameDraft(null)}>撤销修改</button>
          ) : null}
        </div>
      </Section>

      {picking ? (
        <NodePicker
          planId={planId}
          sourceNames={sourceNames}
          sources={catalog?.sources ?? []}
          onClose={() => setPicking(false)}
          onSaved={(result) => { setPicking(false); applyResult(result, '套餐节点已保存') }}
        />
      ) : null}
    </div>
  )
}

function NodePicker({ planId, sources, sourceNames, onClose, onSaved }: {
  planId: string
  sources: CatalogResponse['sources']
  sourceNames: Map<string, string>
  onClose: () => void
  onSaved: (result: PlanNodesResult) => void
}) {
  const toast = useToast()
  const [region, setRegion] = useState<'all' | RegionLabel>('all')
  const [sourceId, setSourceId] = useState('all')
  const [query, setQuery] = useState('')
  const [candidates, setCandidates] = useState<PlanNodeSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [initial, setInitial] = useState<Map<string, Relation | null>>(new Map())
  const [staged, setStaged] = useState<Map<string, Relation | null>>(new Map())

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams()
      if (region !== 'all') params.set('region', region)
      if (sourceId !== 'all') params.set('sourceId', sourceId)
      if (query.trim()) params.set('search', query.trim())
      setLoading(true)
      void api<{ candidates: PlanNodeSummary[] }>(
        `/api/admin/plan-definitions/${encodeURIComponent(planId)}/node-candidates?${params}`,
        { signal: controller.signal },
      ).then((result) => {
        if (controller.signal.aborted) return
        setCandidates(result.candidates)
        setInitial((current) => {
          const next = new Map(current)
          for (const node of result.candidates) if (!next.has(node.nodeId)) next.set(node.nodeId, node.relation)
          return next
        })
        setError('')
      }).catch((cause) => {
        if (!controller.signal.aborted) setError(errorText(cause, '加载候选节点失败'))
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    }, 200)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [planId, query, region, sourceId])

  const relationOf = (node: PlanNodeSummary): Relation | null =>
    staged.has(node.nodeId) ? staged.get(node.nodeId) ?? null : node.relation
  const stage = (nodeId: string, relation: Relation | null) => {
    setStaged((current) => new Map(current).set(nodeId, relation))
  }
  const changed = [...staged.entries()].filter(([nodeId, relation]) => initial.get(nodeId) !== relation)
  const includedCount = candidates.filter((node) => relationOf(node) === 'included').length

  const save = async () => {
    if (busy || changed.length === 0) return
    setBusy(true)
    try {
      const groups: Record<'includedNodeIds' | 'excludedNodeIds' | 'clearedNodeIds', string[]> = {
        includedNodeIds: [], excludedNodeIds: [], clearedNodeIds: [],
      }
      for (const [nodeId, relation] of changed) {
        if (relation === 'included') groups.includedNodeIds.push(nodeId)
        else if (relation === 'excluded') groups.excludedNodeIds.push(nodeId)
        else groups.clearedNodeIds.push(nodeId)
      }
      let result: PlanNodesResult | null = null
      // The update action accepts at most 200 ids per relation per call.
      for (let offset = 0; ; offset += 200) {
        const body = {
          includedNodeIds: groups.includedNodeIds.slice(offset, offset + 200),
          excludedNodeIds: groups.excludedNodeIds.slice(offset, offset + 200),
          clearedNodeIds: groups.clearedNodeIds.slice(offset, offset + 200),
        }
        if (!body.includedNodeIds.length && !body.excludedNodeIds.length && !body.clearedNodeIds.length) break
        result = await api<PlanNodesResult>(`/api/admin/plan-definitions/${encodeURIComponent(planId)}/nodes`, {
          method: 'PUT', body: jsonBody(body),
        })
      }
      if (result) onSaved(result)
    } catch (cause) {
      toast.notifyError(errorText(cause, '保存套餐节点失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      appearance="content"
      open
      size="l"
      busy={busy}
      dirty={changed.length > 0}
      title="选节点"
      onClose={onClose}
      footer={(cancel) => <>
        <span role="status">已改 {changed.length} 个</span>
        <button className="button secondary" type="button" disabled={busy} onClick={cancel}>取消</button>
        <button className="button primary" type="button" disabled={busy || changed.length === 0} onClick={() => void save()}>
          {busy ? '保存中' : '保存节点'}
        </button>
      </>}
    >
      <div className="form-stack">
        <FilterBar
          onReset={query || region !== 'all' || sourceId !== 'all'
            ? () => { setQuery(''); setRegion('all'); setSourceId('all') } : undefined}
        >
          <SearchInput label="搜索节点" placeholder="搜索名称" value={query} onChange={setQuery} />
          <label className="filter-field">
            <span>地区</span>
            <FormSelect aria-label="按地区筛选" value={region}
              onChange={(event) => setRegion(event.currentTarget.value as typeof region)}>
              <option value="all">全部地区</option>
              {REGION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </FormSelect>
          </label>
          <label className="filter-field">
            <span>来源</span>
            <FormSelect aria-label="按来源筛选" value={sourceId}
              onChange={(event) => setSourceId(event.currentTarget.value)}>
              <option value="all">全部来源</option>
              {sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
            </FormSelect>
          </label>
        </FilterBar>
        <div className="dialog-inline-actions">
          <span role="status">当前筛选 {candidates.length} 个 · 已包含 {includedCount} 个</span>
          <button className="button secondary" type="button" disabled={busy || candidates.length === 0}
            onClick={() => setStaged((current) => {
              const next = new Map(current)
              for (const node of candidates) next.set(node.nodeId, 'included')
              return next
            })}>全选当前筛选</button>
          <button className="button secondary" type="button" disabled={busy || candidates.length === 0}
            onClick={() => setStaged((current) => {
              const next = new Map(current)
              for (const node of candidates) next.set(node.nodeId, null)
              return next
            })}>清空当前筛选</button>
        </div>
        {error ? <ErrorState message={error} /> : loading ? <p role="status">正在加载候选节点</p> : (
          <ul className="plan-node-list plan-node-picker" aria-label="候选节点">
            {candidates.map((node) => {
              const relation = relationOf(node)
              return (
                <li key={node.nodeId}>
                  <label className="choice-row">
                    <Checkbox type="checkbox" aria-label={`包含节点 ${node.displayName}`}
                      checked={relation === 'included'}
                      onChange={(event) => stage(node.nodeId, event.currentTarget.checked ? 'included' : null)} />
                    <span className="plan-node-main">
                      <strong>{node.displayName}</strong>
                      <NodeMeta node={node} sourceNames={sourceNames} />
                    </span>
                  </label>
                  {relation === 'excluded'
                    ? <StatusBadge tone="warning" size="xs">已排除</StatusBadge>
                    : relation === 'included' ? <StatusBadge tone="success" size="xs">已包含</StatusBadge> : null}
                  {relation === 'excluded' ? (
                    <button className="button secondary" type="button" onClick={() => stage(node.nodeId, null)}>取消排除</button>
                  ) : (
                    <button className="button secondary" type="button" onClick={() => stage(node.nodeId, 'excluded')}>排除</button>
                  )}
                </li>
              )
            })}
            {candidates.length === 0 ? <li className="dialog-note">暂无匹配节点</li> : null}
          </ul>
        )}
        <p className="dialog-note">取消勾选只是移除；被来源自动纳入覆盖的节点要长期不用，请点「排除」</p>
      </div>
    </Dialog>
  )
}
