import { FormSelect, Input, Textarea } from '../../ui/Controls'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { adminDomains } from '../../app/navigation'
import { errorMessage, api, peekApi, jsonBody } from '../../app/api'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { DataTable, type DataTableColumn } from '../../ui/DataTable'
import { Dialog } from '../../ui/Dialog'
import { ErrorState } from '../../ui/ErrorState'
import { FilterBar } from '../../ui/FilterBar'
import { FormField } from '../../ui/FormField'
import { LoadingState } from '../../ui/LoadingState'
import { Button } from '../../ui/Button'
import { ListPage } from '../../ui/patterns/ListPage'
import { RowActions } from '../../ui/RowActions'
import { Section } from '../../ui/Section'
import { SectionAnchor } from '../../ui/SectionAnchor'
import { ModuleTabs } from '../../ui/SectionTabs'
import { StatusBadge } from '../../ui/StatusBadge'
import { Switch } from '../../ui/Switch'
import { useToast } from '../../ui/Toast'
import { renderMarkdown } from './markdown'
import { formatKbTime, type KbArticle, type KbArticleSummary, type KbCategory } from './types'

const PAGE_SIZE = 20
const opsNav = adminDomains.find((domain) => domain.to === '/system/registration')?.section

type PublishedFilter = 'all' | 'true' | 'false'

type CategoryForm = {
  id: number | null
  name: string
  sort: string
}

type ArticleForm = {
  id: number | null
  categoryId: string
  title: string
  content: string
  published: boolean
  sort: string
}

type PendingDelete = {
  kind: 'category' | 'article'
  id: number
  label: string
}

const EMPTY_CATEGORY_FORM: CategoryForm = { id: null, name: '', sort: '0' }
const EMPTY_ARTICLE_FORM: ArticleForm = {
  id: null,
  categoryId: '',
  title: '',
  content: '',
  published: false,
  sort: '0',
}


function parseSort(value: string): number {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

export function AdminKbPage() {
  const [categories, setCategories] = useState<KbCategory[]>(() => peekApi<{ categories: KbCategory[] }>('/api/admin/kb/categories')?.categories ?? [])
  const [categoriesLoading, setCategoriesLoading] = useState(() => peekApi('/api/admin/kb/categories') === undefined)
  const [categoriesError, setCategoriesError] = useState('')
  const [categoryForm, setCategoryForm] = useState<CategoryForm>(EMPTY_CATEGORY_FORM)
  const [categoryBusy, setCategoryBusy] = useState(false)

  const [page, setPage] = useState(1)
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [publishedFilter, setPublishedFilter] = useState<PublishedFilter>('all')
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) })
  if (categoryFilter !== 'all') params.set('categoryId', categoryFilter)
  if (publishedFilter !== 'all') params.set('published', publishedFilter)
  const articlesPath = `/api/admin/kb/articles?${params}`
  type ArticlesResult = { articles: KbArticleSummary[]; total: number }
  const [articles, setArticles] = useState<KbArticleSummary[]>(() => peekApi<ArticlesResult>(articlesPath)?.articles ?? [])
  const [total, setTotal] = useState(() => peekApi<ArticlesResult>(articlesPath)?.total ?? 0)
  const [articlesLoading, setArticlesLoading] = useState(() => peekApi(articlesPath) === undefined)
  const [articlesError, setArticlesError] = useState('')

  const [editorOpen, setEditorOpen] = useState(false)
  const [articleForm, setArticleForm] = useState<ArticleForm>(EMPTY_ARTICLE_FORM)
  const [baseline, setBaseline] = useState(articleForm)
  const [preview, setPreview] = useState(false)
  const [categoryError, setCategoryError] = useState('')
  const [articleError, setArticleError] = useState('')
  const [formBusy, setFormBusy] = useState(false)

  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)

  const toast = useToast()

  const loadedCategoriesPath = useRef(!categoriesLoading ? '/api/admin/kb/categories' : '')
  const loadedArticlesPath = useRef(!articlesLoading ? articlesPath : '')
  const loadCategories = useCallback(async () => {
    setCategoriesLoading(loadedCategoriesPath.current !== '/api/admin/kb/categories')
    setCategoriesError('')
    try {
      const next = await api<{ categories: KbCategory[] }>('/api/admin/kb/categories')
      loadedCategoriesPath.current = '/api/admin/kb/categories'
      setCategories(next.categories)
    } catch (cause) {
      if (loadedCategoriesPath.current === '/api/admin/kb/categories') toast.notifyError(errorMessage(cause, '加载分类失败'))
      else setCategoriesError(errorMessage(cause, '加载分类失败'))
    } finally {
      setCategoriesLoading(false)
    }
  }, [toast])

  const loadArticles = useCallback(async () => {
    setArticlesLoading(loadedArticlesPath.current !== articlesPath)
    setArticlesError('')
    try {
      const next = await api<ArticlesResult>(articlesPath)
      loadedArticlesPath.current = articlesPath
      setArticles(next.articles)
      setTotal(next.total)
    } catch (cause) {
      if (loadedArticlesPath.current === articlesPath) toast.notifyError(errorMessage(cause, '加载文章失败'))
      else setArticlesError(errorMessage(cause, '加载文章失败'))
    } finally {
      setArticlesLoading(false)
    }
  }, [articlesPath, toast])

  useEffect(() => { loadCategories().catch(() => undefined) }, [loadCategories])
  useEffect(() => { loadArticles().catch(() => undefined) }, [loadArticles])

  const saveCategory = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (categoryBusy) return
    const name = categoryForm.name.trim()
    if (!name) {
      setCategoryError('请填写分类名称')
      document.getElementById('kb-category-name')?.focus()
      return
    }
    setCategoryError('')
    setCategoryBusy(true)
    try {
      const payload = { name, sort: parseSort(categoryForm.sort) }
      if (categoryForm.id === null) {
        await api('/api/admin/kb/categories', { method: 'POST', body: jsonBody(payload) })
        toast.notify('分类已创建')
      } else {
        await api(`/api/admin/kb/categories/${categoryForm.id}`, { method: 'PUT', body: jsonBody(payload) })
        toast.notify('分类已更新')
      }
      setCategoryForm(EMPTY_CATEGORY_FORM)
      await Promise.all([loadCategories(), loadArticles()])
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '保存分类失败'))
    } finally {
      setCategoryBusy(false)
    }
  }

  const editCategory = (category: KbCategory) => {
    setCategoryError('')
    setCategoryForm({ id: category.id, name: category.name, sort: String(category.sort) })
  }

  const openCreate = () => {
    const first = categories[0]
    if (!first) {
      toast.notifyError('请先创建分类')
      return
    }
    const draft = { ...EMPTY_ARTICLE_FORM, categoryId: String(first.id) }
    setBaseline(draft)
    setArticleForm(draft)
    setPreview(false)
    setArticleError('')
    setEditorOpen(true)
  }

  const openEdit = async (article: KbArticleSummary) => {
    if (formBusy) return
    setFormBusy(true)
    try {
      const result = await api<{ article: KbArticle }>(`/api/admin/kb/articles/${article.id}`)
      const draft = {
        id: result.article.id,
        categoryId: String(result.article.categoryId),
        title: result.article.title,
        content: result.article.content,
        published: result.article.published,
        sort: String(result.article.sort),
      }
      setBaseline(draft)
      setArticleForm(draft)
      setPreview(false)
      setArticleError('')
      setEditorOpen(true)
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '加载文章失败'))
    } finally {
      setFormBusy(false)
    }
  }

  const saveArticle = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (formBusy) return
    const title = articleForm.title.trim()
    const content = articleForm.content.trim()
    const categoryId = Number.parseInt(articleForm.categoryId, 10)
    if (!Number.isSafeInteger(categoryId) || categoryId <= 0) {
      setArticleError('请选择分类')
      document.getElementById('kb-category')?.focus()
      return
    }
    if (!title || !content) {
      setPreview(false)
      setArticleError(!title ? '请填写标题' : '请填写正文')
      requestAnimationFrame(() => document.getElementById(!title ? 'kb-article-title-input' : 'kb-article-content')?.focus())
      return
    }
    setArticleError('')
    setFormBusy(true)
    try {
      const payload = {
        categoryId,
        title,
        content,
        published: articleForm.published,
        sort: parseSort(articleForm.sort),
      }
      if (articleForm.id === null) {
        await api('/api/admin/kb/articles', { method: 'POST', body: jsonBody(payload) })
        toast.notify('文章已创建')
      } else {
        await api(`/api/admin/kb/articles/${articleForm.id}`, { method: 'PUT', body: jsonBody(payload) })
        toast.notify('文章已更新')
      }
      setEditorOpen(false)
      setArticleForm(EMPTY_ARTICLE_FORM)
      await loadArticles()
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '保存文章失败'))
    } finally {
      setFormBusy(false)
    }
  }

  const removePending = async () => {
    if (!pendingDelete || deleteBusy) return
    setDeleteBusy(true)
    try {
      if (pendingDelete.kind === 'category') {
        const filterWasCategory = categoryFilter === String(pendingDelete.id)
        await api(`/api/admin/kb/categories/${pendingDelete.id}`, { method: 'DELETE' })
        toast.notify('分类已删除')
        if (categoryForm.id === pendingDelete.id) setCategoryForm(EMPTY_CATEGORY_FORM)
        if (filterWasCategory) {
          setCategoryFilter('all')
          setPage(1)
        }
        await loadCategories()
        if (!filterWasCategory) await loadArticles()
      } else {
        await api(`/api/admin/kb/articles/${pendingDelete.id}`, { method: 'DELETE' })
        toast.notify('文章已删除')
        if (articles.length === 1 && page > 1) setPage(page - 1)
        else await loadArticles()
      }
      setPendingDelete(null)
    } catch (cause) {
      toast.notifyError(errorMessage(cause, '删除失败'))
    } finally {
      setDeleteBusy(false)
    }
  }

  const changeCategoryFilter = (value: string) => {
    setCategoryFilter(value)
    setPage(1)
  }

  const changePublishedFilter = (value: PublishedFilter) => {
    setPublishedFilter(value)
    setPage(1)
  }

  const columns: Array<DataTableColumn<KbArticleSummary>> = [
    {
      key: 'title',
      header: '标题',
      render: (article) => (
        <div><button className="kb-title-button ops-main" type="button" onClick={() => { openEdit(article).catch(() => undefined) }}>
          {article.title}
        </button><span className="ops-meta">{formatKbTime(article.updatedAt)}</span></div>
      ),
    },
    { key: 'categoryName', header: '分类' },
    {
      key: 'published',
      header: '状态',
      render: (article) => article.published
        ? <StatusBadge tone="success">已发布</StatusBadge>
        : <StatusBadge tone="muted">草稿</StatusBadge>,
    },
    { key: 'sort', header: '排序' },
  ]

  const categoryOptions = [
    { value: 'all', label: '全部分类' },
    ...categories.map((category) => ({ value: String(category.id), label: category.name })),
  ]

  const articleCategoryOptions = categories.map((category) => ({
    value: String(category.id),
    label: category.name,
  }))

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const articleEmpty = categories.length === 0
    ? '暂无文章，请先创建分类'
    : categoryFilter === 'all' && publishedFilter === 'all'
      ? '暂无文章'
      : '暂无匹配文章'

  return (
    <ListPage title="知识库" className="kb-admin-page"
      navigation={opsNav && <ModuleTabs {...opsNav} />}
      header={{
        actions: <Button variant="primary" onClick={openCreate} disabled={categories.length === 0}>新建</Button>,
      }}>
      <SectionAnchor query="kbTab=articles">
        <Section title="文章">
        <FilterBar>
          <label className="filter-field">
            <span>分类</span>
            <FormSelect aria-label="按分类筛选" value={categoryFilter} onChange={(event) => changeCategoryFilter(event.currentTarget.value)}>
              {categoryOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </FormSelect>
          </label>
          <label className="filter-field">
            <span>状态</span>
            <FormSelect aria-label="发布状态" value={publishedFilter} onChange={(event) => changePublishedFilter(event.currentTarget.value as PublishedFilter)}>
              <option value="all">全部状态</option>
              <option value="true">已发布</option>
              <option value="false">草稿</option>
            </FormSelect>
          </label>
        </FilterBar>
        {articlesLoading && articles.length === 0 ? <LoadingState label="正在加载文章" /> : null}
        {!articlesLoading && articlesError ? <ErrorState message={articlesError} onRetry={() => { loadArticles().catch(() => undefined) }} /> : null}
        {!articlesLoading && !articlesError ? (
          <DataTable
            columns={columns}
            rows={articles}
            rowKey={(article) => article.id}
            empty={articleEmpty}
            summary={`共 ${total} 条`}
            pagination={{ compact: true, page, pageCount, onPageChange: setPage }}
            rowActions={(article) => (
              <RowActions label={`管理文章 ${article.title}`} actions={[
                { label: '编辑', disabled: formBusy, onClick: () => { openEdit(article).catch(() => undefined) } },
                { label: '删除', onClick: () => setPendingDelete({ kind: 'article', id: article.id, label: article.title }) },
              ]} />
            )}
          />
        ) : null}
      </Section>
      </SectionAnchor>
      <SectionAnchor query="kbTab=categories">
        <Section
        title="分类"
        actions={(
          <button className="button secondary" type="button" disabled={categoriesLoading} onClick={() => { loadCategories().catch(() => undefined) }}>
            刷新
          </button>
        )}
      >
        {categoriesLoading ? <LoadingState label="正在加载分类" /> : null}
        {!categoriesLoading && categoriesError ? <ErrorState message={categoriesError} onRetry={() => { loadCategories().catch(() => undefined) }} /> : null}
        {!categoriesLoading && !categoriesError ? (
          <div className="kb-admin-body">
            <DataTable
              rows={categories}
              rowKey={(category) => category.id}
              empty="暂无分类，先在下方创建第一个分类"
              summary={`共 ${categories.length} 个`}
              rowActions={(category) => (
                <RowActions label={`管理分类 ${category.name}`} actions={[
                  { label: '编辑', disabled: categoryBusy, onClick: () => editCategory(category) },
                  { label: '删除', disabled: categoryBusy, onClick: () => setPendingDelete({ kind: 'category', id: category.id, label: category.name }) },
                ]} />
              )}
              columns={[
                { key: 'name', header: '分类', render: (category) => <strong className="ops-main">{category.name}<span className="ops-meta">ID {category.id}</span></strong> },
                { key: 'sort', header: '排序' },
              ]}
            />

            <form className="kb-category-form" onSubmit={saveCategory} noValidate>
              <h3 className="kb-subtitle">{categoryForm.id === null ? '新建分类' : '编辑分类'}</h3>
              <div className="kb-form-grid">
                <FormField label="分类名称" htmlFor="kb-category-name">
                  <Input
                    aria-invalid={!!categoryError} aria-describedby="kb-category-error" id="kb-category-name"
                    type="text"
                    maxLength={60}
                    required
                    value={categoryForm.name}
                    disabled={categoryBusy}
                    onChange={(event) => setCategoryForm({ ...categoryForm, name: event.currentTarget.value })}
                  />
                  <div id="kb-category-error" role={categoryError ? 'alert' : undefined} style={{ height: '2lh', overflow: 'auto', color: 'var(--color-danger)' }}>{categoryError}</div>
                </FormField>
                <FormField label="排序" htmlFor="kb-category-sort" hintTip="越小越靠前">
                  <Input
                    id="kb-category-sort"
                    type="number"
                    min={0}
                    max={100000}
                    step={1}
                    inputMode="numeric"
                    value={categoryForm.sort}
                    disabled={categoryBusy}
                    onChange={(event) => setCategoryForm({ ...categoryForm, sort: event.currentTarget.value })}
                  />
                </FormField>
              </div>
              <div className="kb-form-actions">
                {categoryForm.id !== null ? (
                  <button className="button secondary" type="button" disabled={categoryBusy} onClick={() => setCategoryForm(EMPTY_CATEGORY_FORM)}>
                    取消编辑
                  </button>
                ) : null}
                <button className="button primary" type="submit" disabled={categoryBusy}>
                  {categoryForm.id === null ? '创建' : '保存'}
                </button>
              </div>
            </form>
          </div>
        ) : null}
      </Section>
      </SectionAnchor>

      <Dialog
        open={editorOpen}
        appearance="content"
        title={articleForm.id === null ? '新建文章' : '编辑文章'}
        size="xl"
        busy={formBusy}
        onClose={() => setEditorOpen(false)}

        dirty={JSON.stringify(articleForm) !== JSON.stringify(baseline)}
        footer={(cancel) => <>
          <button className="button secondary" type="button" disabled={formBusy} onClick={cancel}>取消</button>
          <button className="button primary" form="kb-article-editor" type="submit" disabled={formBusy}>{articleForm.id === null ? '创建' : '保存'}</button>
        </>}
      >
        <form id="kb-article-editor" className="kb-form" onSubmit={saveArticle} noValidate>
          <div id="kb-article-error" role={articleError ? 'alert' : undefined} style={{ height: '2lh', overflow: 'auto', color: 'var(--color-danger)' }}>{articleError}</div>
          <FormField label="分类" htmlFor="kb-category">
            <FormSelect id="kb-category" aria-invalid={articleError === '请选择分类'} aria-describedby="kb-article-error" aria-label="文章分类"  value={articleForm.categoryId} disabled={formBusy}
              onChange={(event) => setArticleForm({ ...articleForm, categoryId: event.currentTarget.value })}>
              {articleCategoryOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </FormSelect>
          </FormField>
          <FormField label="标题" htmlFor="kb-article-title-input">
            <Input
              aria-invalid={articleError === '请填写标题'} aria-describedby="kb-article-error" id="kb-article-title-input"
              type="text"
              maxLength={160}
              required
              value={articleForm.title}
              disabled={formBusy}
              onChange={(event) => setArticleForm({ ...articleForm, title: event.currentTarget.value })}
            />
          </FormField>
          <div>
            <button type="button" className="button secondary" aria-pressed={preview} onClick={() => setPreview(!preview)}>
              {preview ? '编辑正文' : '预览'}
            </button>
            <div style={{ height: '22rem', overflow: 'auto' }}>
              {preview ? <section aria-label="预览" className="kb-markdown"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(articleForm.content) }} />
                : <FormField label="正文" htmlFor="kb-article-content" hintTip="Markdown">
                  <Textarea id="kb-article-content" rows={14} maxLength={100_000} required
                    aria-invalid={articleError === '请填写正文'} aria-describedby="kb-article-error"
                    value={articleForm.content} disabled={formBusy}
                    onChange={(event) => setArticleForm({ ...articleForm, content: event.currentTarget.value })} />
                </FormField>}
            </div>
          </div>
          <div className="kb-form-grid">
            <FormField label="排序" htmlFor="kb-article-sort" hintTip="越小越靠前">
              <Input
                id="kb-article-sort"
                type="number"
                min={0}
                max={100000}
                step={1}
                inputMode="numeric"
                value={articleForm.sort}
                disabled={formBusy}
                onChange={(event) => setArticleForm({ ...articleForm, sort: event.currentTarget.value })}
              />
            </FormField>
            <FormField label="发布给用户">
              <Switch
                checked={articleForm.published}
                onChange={(checked) => setArticleForm({ ...articleForm, published: checked })}
                disabled={formBusy}
                ariaLabel="发布给用户"
              />
            </FormField>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={pendingDelete !== null}
        appearance="content"
        title={pendingDelete?.kind === 'category' ? '删除分类' : '删除文章'}
        description={pendingDelete?.kind === 'category'
          ? `将删除分类「${pendingDelete.label}」；分类下仍有文章时不能删除`
          : `将删除文章「${pendingDelete?.label ?? ''}」，删除后用户端不再显示`}
        confirmLabel={pendingDelete?.kind === 'category' ? '删除分类' : '删除文章'}
        danger
        busy={deleteBusy}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => { removePending().catch(() => undefined) }}
      />
    </ListPage>
  )
}
