import type { ComponentProps, ReactNode } from 'react'
import { DataTable } from '../DataTable'
import { ErrorState } from '../ErrorState'
import { PageContainer } from '../PageContainer'
import { PageHeader } from '../PageHeader'
import { Pagination } from '../Pagination'

export function ListPage({ title, navigation, actions, header, className, children }: {
  title: string
  navigation?: ReactNode
  actions?: ReactNode
  header?: Pick<ComponentProps<typeof PageHeader>, 'actions' | 'id' | 'status' | 'leading' | 'description' | 'showDescription'>
  className?: string
  children: ReactNode
}) {
  return <PageContainer width="list" className={className}>
    <PageHeader title={title} navigation={navigation} {...header} />
    <section className="content-stack" aria-label={title}>
      {actions && <div className="content-page-actions">{actions}</div>}
      {children}
    </section>
  </PageContainer>
}

type ListResultsState =
  | { kind: 'loading'; label: string }
  | { kind: 'refreshing'; label: string }
  | { kind: 'error'; message: string; onRetry: () => void }
  | { kind: 'empty'; content: ReactNode }
  | { kind: 'ready' }

export function ListResults<T>({ filters, selection, state, table, className }: {
  className?: string
  filters: ReactNode
  selection?: ReactNode
  state: ListResultsState
  table: Omit<ComponentProps<typeof DataTable<T>>, 'loadingLabel' | 'refreshingLabel' | 'toolbar'>
}) {
  const { pagination, summary } = table
  return <div className={className ? `content-stack ${className}` : 'content-stack'}>
    {filters}
    {state.kind === 'error' ? <ErrorState message={state.message} onRetry={state.onRetry} /> : <>
      {selection}
      {state.kind === 'empty' ? <>
        {state.content}
        {(pagination || summary) && <footer className="section-footer">
          {summary && <span className="sp-table-summary">{summary}</span>}
          {pagination && <Pagination {...pagination} />}
        </footer>}
      </> : <DataTable {...table}
        loadingLabel={state.kind === 'loading' ? state.label : undefined}
        refreshingLabel={state.kind === 'refreshing' ? state.label : undefined} />}
    </>}
  </div>
}
