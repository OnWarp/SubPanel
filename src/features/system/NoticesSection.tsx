import { adminContentTabs } from '../../app/navigation'
import { SettingsTabs } from '../../ui/SectionTabs'
import { FilterBar } from '../../ui/FilterBar'
import { SearchInput } from '../../ui/SearchInput'
import { RelativeTime } from '../admin-resources/RelativeTime'
import { Button } from '../../ui/Button'
import { ListPage } from '../../ui/patterns/ListPage'
import { Dialog } from '../../ui/Dialog'
import { DataTable } from '../../ui/DataTable'
import { RowActions } from '../../ui/RowActions'
import { StatusBadge } from '../../ui/StatusBadge'
import { Input, Textarea, DateTimeInput } from '../../ui/Controls'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { errorMessage, api, peekApi, jsonBody } from '../../app/api'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { ErrorState } from '../../ui/ErrorState'
import { FormField } from '../../ui/FormField'
import { LoadingState } from '../../ui/LoadingState'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import { type Notice } from '../notices/types'

type NoticeForm = {
  title: string
  body: string
  sortOrder: string
  visible: boolean
  publishedAt: string
}

const EMPTY_FORM: NoticeForm = {
  title: '',
  body: '',
  sortOrder: '0',
  visible: true,
  publishedAt: '',
}


function toDateTimeInput(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function NoticesSection() {
  const [open, setOpen] = useState(false)
  const [formError, setFormError] = useState('')
  const [baseline, setBaseline] = useState(EMPTY_FORM)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<Notice[]>(() => peekApi<{ notices: Notice[] }>('/api/admin/notices')?.notices ?? [])
  const [loading, setLoading] = useState(() => peekApi<{ notices: Notice[] }>('/api/admin/notices') === undefined)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [form, setForm] = useState<NoticeForm>(EMPTY_FORM)
  const [pendingDelete, setPendingDelete] = useState<Notice | null>(null)
  const toast = useToast()

  const loadedPath = useRef(!loading ? '/api/admin/notices' : '')
  const load = useCallback(async () => {
    setLoading(loadedPath.current !== '/api/admin/notices')
    setLoadError('')
    try {
      const next = await api<{ notices: Notice[] }>('/api/admin/notices')
      loadedPath.current = '/api/admin/notices'
      setItems(next.notices)
    } catch (cause) {
      if (loadedPath.current === '/api/admin/notices') toast.notifyError(errorMessage(cause, '加载公告失败'))
      else setLoadError(errorMessage(cause, '加载公告失败'))
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => { load().catch(() => undefined) }, [load])

  const resetForm = () => {
    setOpen(false)
    setFormError('')
    setBaseline(EMPTY_FORM)
    setEditingId(null)
    setForm(EMPTY_FORM)
  }

  const startEdit = (notice: Notice) => {
    setEditingId(notice.id)
    const draft = {
      title: notice.title,
      body: notice.body,
      sortOrder: String(notice.sortOrder),
      visible: notice.visible,
      publishedAt: toDateTimeInput(notice.publishedAt),
    }
    setBaseline(draft)
    setForm(draft)
    setFormError('')
    setOpen(true)
  }

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const title = form.title.trim()
    const body = form.body.trim()
    if (!title || !body) {
      setFormError(!title ? '请填写标题' : '请填写正文')
      document.getElementById(!title ? 'ntc-title' : 'ntc-body')?.focus()
      return
    }
    setFormError('')
    const parsedOrder = Number.parseInt(form.sortOrder, 10)
    const payload: Record<string, unknown> = {
      title,
      body,
      sortOrder: Number.isFinite(parsedOrder) && parsedOrder >= 0 ? parsedOrder : 0,
      visible: form.visible,
    }
    if (form.publishedAt) payload.publishedAt = new Date(form.publishedAt).toISOString()

    setBusy(true)
    const task = 'notice-save'
    if (toast.start) toast.start(task, '正在保存公告')
    else toast.notify('正在保存公告')
    try {
      if (editingId === null) {
        await api('/api/admin/notices', { method: 'POST', body: jsonBody(payload) })
        if (toast.succeed) toast.succeed(task, '公告已发布')
        else toast.notify('公告已发布')
      } else {
        await api(`/api/admin/notices/${editingId}`, { method: 'PUT', body: jsonBody(payload) })
        if (toast.succeed) toast.succeed(task, '公告已更新')
        else toast.notify('公告已更新')
      }
      await load()
      resetForm()
    } catch (cause) {
      const reason = errorMessage(cause, editingId === null ? '公告发布失败' : '公告更新失败')
      if (toast.fail) toast.fail(task, reason)
      else toast.notifyError(reason)
    } finally {
      setBusy(false)
    }
  }

  const toggleVisible = async (notice: Notice, visible: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      const result = await api<{ notice: Notice }>(`/api/admin/notices/${notice.id}`, {
        method: 'PUT',
        body: jsonBody({ visible }),
      })
      setItems((current) => current.map((item) => item.id === result.notice.id ? result.notice : item))
      toast.notify(visible ? '公告已显示' : '公告已隐藏')
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '公告更新失败'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!pendingDelete || busy) return
    setBusy(true)
    try {
      await api(`/api/admin/notices/${pendingDelete.id}`, { method: 'DELETE' })
      if (editingId === pendingDelete.id) resetForm()
      setPendingDelete(null)
      toast.notify('公告已删除')
      await load()
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '删除公告失败'))
    } finally {
      setBusy(false)
    }
  }

  const needle = query.trim().toLocaleLowerCase()
  const results = items.filter(item => item.title.toLocaleLowerCase().includes(needle))
  const actions = <>
    <Button variant="secondary" disabled={loading} onClick={() => { load().catch(() => undefined) }}>刷新</Button>
    <Button variant="primary" disabled={loading || !!loadError || busy} onClick={() => { resetForm(); setOpen(true) }}>新建公告</Button>
  </>

  const content = (
    <div className="content-stack">
      <FilterBar actions={actions}>
        <SearchInput label="搜索公告" placeholder="搜索公告" value={query} onChange={setQuery} />
      </FilterBar>
      {loading ? <LoadingState label="正在加载公告" /> : null}
      {!loading && loadError ? <div><ErrorState message={loadError} onRetry={() => { load().catch(() => undefined) }} /></div> : null}
      {!loading && !loadError ? (
        <DataTable
          rows={results}
          rowKey={(notice) => notice.id}
          empty={needle ? "无匹配公告" : "暂无公告"}
          summary={`共 ${results.length} 条`}
          rowActions={(notice) => (
            <RowActions label={`管理公告 ${notice.title}`} actions={[
              { label: '编辑', disabled: busy, onClick: () => startEdit(notice) },
              { label: notice.visible ? '隐藏' : '显示', disabled: busy, onClick: () => { void toggleVisible(notice, !notice.visible) } },
              { label: '删除', disabled: busy, onClick: () => setPendingDelete(notice) },
            ]} />
          )}
          columns={[
            { key: 'title', header: '标题', render: (notice) => <strong className="ops-main">{notice.title}</strong> },
            { key: 'visible', header: '状态', render: (notice) => <StatusBadge tone={notice.visible ? 'success' : 'muted'}>{notice.visible ? '显示中' : '已隐藏'}</StatusBadge> },
            { key: 'sortOrder', header: '排序' },
            { key: 'publishedAt', header: '发布时间', render: (notice) => <RelativeTime value={notice.publishedAt} /> },
          ]}
        />
      ) : null}

      <Dialog open={open} appearance="content" title={editingId === null ? '新建公告' : '编辑公告'} size="l" busy={busy}
        dirty={JSON.stringify(form) !== JSON.stringify(baseline)} onClose={resetForm}
        footer={(cancel) => <>
          <button className="button secondary" type="button" disabled={busy} onClick={cancel}>取消</button>
          <button className="button primary" form="notice-editor" type="submit" disabled={busy}>{editingId === null ? '发布' : '保存'}</button>
        </>}>
        <form id="notice-editor" className="form-stack" onSubmit={save} noValidate>
          <FormField label="标题" htmlFor="ntc-title">
            <Input
              aria-invalid={formError === '请填写标题'} aria-describedby="ntc-title-error"
              id="ntc-title"
              type="text"
              maxLength={120}
              required
              value={form.title}
              disabled={busy}
              onChange={(event) => setForm({ ...form, title: event.currentTarget.value })}
            />
            <div id="ntc-title-error" role={formError === "请填写标题" && formError ? 'alert' : undefined} style={{ height: '2lh', overflow: 'auto', color: 'var(--color-danger)' }}>{formError === "请填写标题" && formError}</div>
          </FormField>
          <FormField label="正文" htmlFor="ntc-body">
            <Textarea
              aria-invalid={formError === '请填写正文'} aria-describedby="ntc-body-error"
              id="ntc-body"
              rows={5}
              maxLength={20_000}
              required
              value={form.body}
              disabled={busy}
              onChange={(event) => setForm({ ...form, body: event.currentTarget.value })}
            />
            <div id="ntc-body-error" role={formError === "请填写正文" && formError ? 'alert' : undefined} style={{ height: '2lh', overflow: 'auto', color: 'var(--color-danger)' }}>{formError === "请填写正文" && formError}</div>
          </FormField>
          <div className="sys-grid">
            <FormField label="排序" htmlFor="ntc-sort" hintTip="越小越靠前">
              <Input
                id="ntc-sort"
                type="number"
                min={0}
                max={100000}
                step={1}
                inputMode="numeric"
                value={form.sortOrder}
                disabled={busy}
                onChange={(event) => setForm({ ...form, sortOrder: event.currentTarget.value })}
              />
            </FormField>
            <FormField label="发布时间（留空为现在）" htmlFor="ntc-published">
              <DateTimeInput
                id="ntc-published"
                type="datetime-local"
                value={form.publishedAt}
                disabled={busy}
                onChange={(event) => setForm({ ...form, publishedAt: event.currentTarget.value })}
              />
            </FormField>
            <FormField label="显示给用户">
              <Switch
                checked={form.visible}
                onChange={(checked) => setForm({ ...form, visible: checked })}
                disabled={busy}
                ariaLabel="显示给用户"
              />
            </FormField>
          </div>
          <details><summary>预览</summary>
            <strong>{form.title}</strong>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{form.body}</p>
          </details>
        </form>
      </Dialog>

      <ConfirmDialog
        open={pendingDelete !== null}
        appearance="content"
        title="删除公告"
        description="删除后用户端不再显示，且无法恢复"
        confirmLabel="删除公告"
        danger
        busy={busy}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => { remove().catch(() => undefined) }}
      />
    </div>
  )

  return <ListPage title="运营管理" navigation={<SettingsTabs {...adminContentTabs} />}>
    {content}
  </ListPage>
}
