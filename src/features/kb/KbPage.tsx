import { BookOpen, ChevronRight, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, ApiClientError } from '../../app/api'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorState } from '../../ui/ErrorState'
import { LoadingState } from '../../ui/LoadingState'
import { PageContainer } from '../../ui/PageContainer'
import { PageHeader } from '../../ui/PageHeader'
import { SearchInput } from '../../ui/SearchInput'
import { formatKbTime, type KbArticleSummary, type UserKbCategory } from './types'

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof ApiClientError ? cause.message : fallback
}

function ArticleLink({ article }: { article: KbArticleSummary }) {
  return (
    <li>
      <Link className="kb-article-link" to={`/kb/${article.id}`}>
        <span className="kb-article-link-main">
          <span className="kb-article-link-title">{article.title}</span>
          <span className="kb-article-link-meta">更新于 {formatKbTime(article.updatedAt)}</span>
        </span>
        <ChevronRight aria-hidden="true" size={16} />
      </Link>
    </li>
  )
}

export function KbPage({ categories }: { categories: UserKbCategory[] }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<KbArticleSummary[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [searchNonce, setSearchNonce] = useState(0)
  const [denied, setDenied] = useState('')

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed === '') {
      setResults(null)
      setSearchError('')
      setSearching(false)
      return
    }
    let cancelled = false
    const path = `/api/kb/search?q=${encodeURIComponent(trimmed)}`
    setResults(null)
    setSearching(true)
    setSearchError('')
    const timer = window.setTimeout(() => {
      void api<{ articles: KbArticleSummary[] }>(path)
        .then((result) => {
          if (!cancelled) setResults(result.articles)
        })
        .catch((cause: unknown) => {
          if (!cancelled) {
            setResults(null)
            if (cause instanceof ApiClientError && cause.status === 403) setDenied(cause.message)
            setSearchError(errorMessage(cause, '搜索失败'))
          }
        })
        .finally(() => {
          if (!cancelled) setSearching(false)
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, searchNonce])

  if (denied) return <ErrorState message={denied} />

  const searchingActive = query.trim() !== ''

  return (
    <PageContainer width="list">
      <PageHeader title="知识库" />

      <div className="kb-search">
        <SearchInput
          value={query}
          onChange={setQuery}
          label="搜索知识库"
          placeholder="搜索标题或正文"
        />
      </div>

      {searchingActive ? (
        <section className="data-section kb-search-results" aria-label="搜索结果">
          <h2 className="kb-section-title">搜索结果</h2>
          {searching ? <LoadingState label="正在搜索" /> : null}
          {!searching && searchError ? <ErrorState message={searchError} onRetry={() => setSearchNonce((value) => value + 1)} /> : null}
          {!searching && !searchError && results && results.length === 0 ? (
            <EmptyState icon={Search} title="没有匹配的文章" description="换一个关键词再试试" />
          ) : null}
          {!searching && !searchError && results && results.length > 0 ? (
            <ul className="kb-article-list">
              {results.map((article) => (
                <li key={article.id}>
                  <Link className="kb-article-link" to={`/kb/${article.id}`}>
                    <span className="kb-article-link-main">
                      <span className="kb-article-link-title">{article.title}</span>
                      <span className="kb-article-link-meta">{article.categoryName}</span>
                    </span>
                    <ChevronRight aria-hidden="true" size={16} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {!searchingActive && categories.length === 0 ? (
        <EmptyState icon={BookOpen} title="暂无文章" />
      ) : null}

      {!searchingActive && categories.length > 0 ? (
        <div className="kb-category-stack">
          {categories.map((category) => (
            <section key={category.id} className="data-section kb-category" aria-labelledby={`kb-category-${category.id}`}>
              <h2 id={`kb-category-${category.id}`} className="kb-section-title">{category.name}</h2>
              <ul className="kb-article-list">
                {category.articles.map((article) => <ArticleLink key={article.id} article={article} />)}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
    </PageContainer>
  )
}
