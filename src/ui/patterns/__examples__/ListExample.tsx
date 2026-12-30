import { useState } from 'react'
import { BatchToolbar } from '../../BatchToolbar'
import { Button } from '../../Button'
import { EmptyState } from '../../EmptyState'
import { FilterBar } from '../../FilterBar'
import { RowActions } from '../../RowActions'
import { SearchInput } from '../../SearchInput'
import { ListPage, ListResults } from '../ListPage'

const records = [
  { id: 1, name: 'Weekly-operations-notifications-for-the-entire-organization-and-all-external-collaborators' },
  { id: 2, name: '服务状态通知' },
]

export function ListExample({ scenario }: { scenario?: string }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(false)
  const [page, setPage] = useState(1)
  const [pendingPage, setPendingPage] = useState<number>()
  const [failed, setFailed] = useState(scenario === 'error')
  const [message, setMessage] = useState('')
  const rows = scenario === 'empty' ? [] : records.slice(page - 1, page).filter(row => row.name.includes(query))
  const state = failed ? { kind: 'error', message: '加载通知规则失败', onRetry: () => setFailed(false) } as const
    : scenario === 'loading' ? { kind: 'loading', label: '正在加载通知规则' } as const
    : pendingPage ? { kind: 'refreshing', label: '正在更新通知规则' } as const
    : rows.length === 0 ? { kind: 'empty', content: <EmptyState title={query ? '暂无匹配规则' : '暂无通知规则'}
      onReset={query ? () => { setQuery(''); setPage(1) } : undefined}>
      <Button onClick={() => setMessage('已创建通知规则')}>创建通知规则</Button>
    </EmptyState> } as const
    : { kind: 'ready' } as const

  function changePage(next: number) {
    if (pendingPage || next === page) return
    setPendingPage(next)
    window.setTimeout(() => {
      setPage(next)
      setSelected(false)
      setPendingPage(undefined)
    }, 500)
  }

  return <ListPage title="通知规则" actions={
    <Button variant="primary" size="page" onClick={() => setMessage('已创建通知规则')}>创建通知规则</Button>
  }>
    {message && <p role="status">{message}</p>}
    <ListResults state={state}
      filters={<FilterBar>
        <SearchInput label="搜索规则" value={query} onChange={(value) => {
          setQuery(value)
          setSelected(false)
        }} />
      </FilterBar>}
      selection={<BatchToolbar selectedCount={Number(selected)} totalCount={rows.length}
        onSelectAll={() => setSelected(true)} onClear={() => setSelected(false)}
        actions={[{ key: 'enable', label: '启用规则', onClick: () => setMessage('已启用通知规则') }]} />}
      table={{
        columns: [{
          key: 'selected', header: '选择', width: 56,
          render: () => <input type="checkbox" aria-label="选择规则" checked={selected} onChange={event => setSelected(event.currentTarget.checked)} />,
        }, { key: 'name', header: '名称' }],
        rows, rowKey: row => row.id,
        rowActions: () => <RowActions actions={[{ label: '查看规则', onClick: () => setMessage('已查看通知规则') }]} />,
        pagination: {
          compact: true, page, pageCount: scenario === 'empty' ? 1 : records.length, onPageChange: changePage,
        },
      }}
    />
  </ListPage>
}
