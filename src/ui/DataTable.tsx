import { Inbox } from 'lucide-react'
import { useRetainedResult } from './use-retained-result'
import type { ReactNode } from 'react'
import { Skeleton } from './LoadingState'
import { Pagination, type PaginationProps } from './Pagination'

export type DataTableAlign = 'left' | 'right' | 'center'

export type DataTableColumn<T> = {
  key: string
  header: ReactNode
  headerContent?: ReactNode
  /** Narrow-screen row label. Falls back to a string header. */
  label?: string
  hideBelow?: 'desktop' | 'tablet'
  sortDirection?: 'ascending' | 'descending' | 'none'
  width?: number | string
  align?: DataTableAlign
  render?: (row: T) => ReactNode
}

type DataTableProps<T> = {
  columns: Array<DataTableColumn<T>>
  rows: T[]
  rowKey: (row: T) => string | number
  empty?: ReactNode
  loadingLabel?: string
  refreshingLabel?: string
  toolbar?: ReactNode
  rowActions?: (row: T) => ReactNode
  pagination?: PaginationProps
  /** Count or scope line shown with the pager. */
  summary?: ReactNode
  flat?: boolean
  className?: string
}

function alignClass(align?: DataTableAlign) {
  if (align === 'right') return ' sp-align-right'
  if (align === 'center') return ' sp-align-center'
  return ''
}

function columnClass(column: Pick<DataTableColumn<unknown>, 'align' | 'hideBelow'>) {
  return [alignClass(column.align).trim(), column.hideBelow && `sp-column-${column.hideBelow}`].filter(Boolean).join(' ') || undefined
}

function widthStyle(width?: number | string) {
  if (width === undefined) return undefined
  return { width: typeof width === 'number' ? `${width}px` : width }
}

function columnLabel(column: { header: ReactNode; label?: string }) {
  if (column.label) return column.label
  return typeof column.header === 'string' ? column.header : ''
}

export function DataTable<T>({ columns, rows, rowKey, empty, loadingLabel, pagination, summary, toolbar, rowActions, refreshingLabel, flat = false, className }: DataTableProps<T>) {
  const busy = Boolean(loadingLabel || refreshingLabel)
  const previous = useRetainedResult(rows, busy)
  const visibleRows = previous ?? (loadingLabel ? [] : rows)
  const skeleton = busy && !visibleRows.length
  const columnCount = columns.length + Number(Boolean(rowActions))
  return (
    <>
      {toolbar}
      <div className={`sp-table-wrap${flat ? ' sp-table-flat' : ''}${className ? ` ${className}` : ''}`}>
        {(loadingLabel || refreshingLabel) && <span className={skeleton ? 'sr-only' : 'sp-table-loading-label'} role="status">{(loadingLabel ?? refreshingLabel)?.replace(/…?$/u, '…')}</span>}
        <table className="sp-table" aria-busy={Boolean(loadingLabel || refreshingLabel) || undefined}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.key} scope="col" style={widthStyle(column.width)} aria-sort={column.sortDirection} className={columnClass(column)}>
                  {column.headerContent ?? column.header}
                </th>
              ))}
              {rowActions && <th scope="col" className="sp-align-right">操作</th>}
            </tr>
          </thead>
          <tbody>
            {skeleton ? [0, 1, 2].map((index) => (
              <tr key={index} aria-hidden="true">
                {columns.map((column) => (
                  <td key={column.key} data-label={columnLabel(column)} className={columnClass(column)}><Skeleton /></td>
                ))}
                {rowActions && <td className="sp-align-right" data-label="操作"><Skeleton /></td>}
              </tr>
            )) : visibleRows.length === 0 ? (
              <tr>
                <td colSpan={columnCount} className="empty-row">{typeof empty === 'string' || empty == null
                  ? <span className="sp-table-empty"><Inbox size={20} aria-hidden="true" />{empty ?? '暂无数据'}</span>
                  : empty}</td>
              </tr>
            ) : visibleRows.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((column) => {
                  const content = column.render
                    ? column.render(row)
                    : (row as Record<string, unknown>)[column.key] as ReactNode
                  return (
                    <td key={column.key} data-label={columnLabel(column)} className={columnClass(column)}>
                      {content == null || content === '' ? '—' : content}
                    </td>
                  )
                })}
                {rowActions && <td className="sp-align-right" data-label="操作">{rowActions(row)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
        {(pagination || summary) ? <div className="sp-table-pagination" inert={busy}>{summary ? <span className="sp-table-summary">{summary}</span> : null}{pagination ? <Pagination {...pagination} /> : null}</div> : null}
      </div>
    </>
  )
}
