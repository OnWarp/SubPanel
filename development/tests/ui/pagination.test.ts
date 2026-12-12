import { describe, expect, it } from 'vitest'
import { pageCountOf, pageMeta } from '../../../shared/pagination'

describe('list pagination contract', () => {
  it('derives the page count from the server total', () => {
    expect(pageCountOf(0, 50)).toBe(1)
    expect(pageCountOf(1, 50)).toBe(1)
    expect(pageCountOf(50, 50)).toBe(1)
    expect(pageCountOf(51, 50)).toBe(2)
    expect(pageCountOf(150, 50)).toBe(3)
    // Unbounded pages stay on a single page.
    expect(pageCountOf(300, -1)).toBe(1)
  })

  it('marks hasMore only while an unread tail exists', () => {
    const page = { limit: 2, offset: 0 }
    expect(pageMeta(page, 5, 2)).toEqual({ total: 5, limit: 2, offset: 0, hasMore: true })
    expect(pageMeta({ limit: 2, offset: 4 }, 5, 1)).toEqual({ total: 5, limit: 2, offset: 4, hasMore: false })
    expect(pageMeta({ limit: 2, offset: 2 }, 5, 2)).toEqual({ total: 5, limit: 2, offset: 2, hasMore: true })
    expect(pageMeta({ limit: 50, offset: 0 }, 0, 0)).toEqual({ total: 0, limit: 50, offset: 0, hasMore: false })
  })
})
