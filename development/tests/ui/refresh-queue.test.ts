import { expect, it } from 'vitest'
import { createRefreshQueue } from '../../../src/features/catalog/refreshQueue'

it('shares three slots across refresh-all and single requests and counts completions', async () => {
  const refresh = createRefreshQueue()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started: string[] = []
  const progress: number[] = []
  const request = async ({ id }: { id: string }) => {
    started.push(id)
    await gate
    if (id === 'b') throw new Error('timeout')
  }
  const all = refresh(['a', 'b', 'c', 'd'].map(id => ({ id })), request, String, n => progress.push(n))
  const single = refresh([{ id: 'e' }], request, String, () => {})
  expect(started).toEqual(['a', 'b', 'c'])
  release()
  expect(await all).toEqual({ succeeded: 3, failures: new Map([['b', 'Error: timeout']]) })
  expect((await single).succeeded).toBe(1)
  expect(progress).toEqual([1, 2, 3, 4])
  expect(started).toEqual(['a', 'b', 'c', 'd', 'e'])
})
