// Phase-3 unified list contract (audit §5.2): ordinary offset-paginated
// endpoints expose this metadata block next to their legacy collection key.
// Cursor-paginated endpoints keep their cursor envelope instead.
export interface PageMeta {
  total: number
  limit: number
  offset: number
  hasMore: boolean
}

export interface PaginatedResult<T> extends PageMeta {
  items: T[]
}

export interface PageRequest {
  limit: number
  offset: number
}

export function pageMeta(page: PageRequest, total: number, returned: number) {
  return { total, limit: page.limit, offset: page.offset, hasMore: page.offset + returned < total }
}

export function pageCountOf(total: number, limit: number) {
  if (limit <= 0) return 1
  return Math.max(1, Math.ceil(total / limit))
}
