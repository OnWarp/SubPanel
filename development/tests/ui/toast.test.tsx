import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createToastStore } from '../../../src/ui/Toast'

describe('toast lifecycle', () => {
  let store: ReturnType<typeof createToastStore>
  const visible = () => store.snapshot().map(({ message, tone }) => [message, tone])
  const advance = (ms: number) => vi.advanceTimersByTime(ms)

  beforeEach(() => {
    vi.useFakeTimers()
    store = createToastStore()
  })
  afterEach(() => {
    store.api.dismiss()
    vi.useRealTimers()
  })

  it('updates one progress toast in place, keeps it until completion, and expires success after 3 seconds', () => {
    const { start, update, succeed } = store.api
    start('refresh', '1/3')
    start('other', 'In progress')
    start('refresh', '2/3')
    update('refresh', '3/3')
    advance(20_000)
    expect(visible()).toEqual([['3/3', 'progress'], ['In progress', 'progress']])

    succeed('refresh', 'Complete')
    update('refresh', 'Ignored')
    advance(2999)
    expect(visible()).toEqual([['Complete', 'note'], ['In progress', 'progress']])
    advance(1)
    expect(visible()).toEqual([['In progress', 'progress']])
  })

  it('changes progress to error in place and expires a normal failure after 8 seconds', () => {
    store.api.start('refresh', 'In progress')
    store.api.start('other', 'Other')
    store.api.fail('refresh', 'Failed')
    advance(7999)
    expect(visible()).toEqual([['Failed', 'error'], ['Other', 'progress']])
    advance(1)
    expect(visible()).toEqual([['Other', 'progress']])
  })

  it('retains persistent and retryable failures and guards throwing retry handlers', () => {
    const retry = vi.fn(() => { throw new Error('Retry failed') })
    store.api.fail('a', 'Persistent', { persistent: true })
    store.api.fail('b', 'Retryable', { retry })
    advance(30_000)
    expect(visible()).toHaveLength(2)
    expect(() => store.retry('b')).not.toThrow()
    expect(retry).toHaveBeenCalledOnce()
    expect(visible()).toHaveLength(2)

    const restart = vi.fn(() => store.api.start('b', 'Retrying'))
    store.api.fail('b', 'Retryable', { retry: restart })
    store.retry('b')
    expect(restart).toHaveBeenCalledOnce()
    expect(visible()).toEqual([['Persistent', 'error'], ['Retrying', 'progress']])
  })

  it('evicts the oldest visible success first and reveals queued progress with its latest count', () => {
    const { start, update, notify, fail, dismiss } = store.api
    start('a', 'Progress')
    notify('Old success')
    notify('New success')
    fail('b', 'First failure', { persistent: true })
    expect(visible()).toEqual([['Progress', 'progress'], ['New success', 'note'], ['First failure', 'error']])
    fail('c', 'Second failure', { persistent: true })
    start('d', 'Queued 1/2')
    update('d', 'Queued 2/2')
    expect(visible()).toEqual([['Progress', 'progress'], ['First failure', 'error'], ['Second failure', 'error']])
    dismiss('b')
    expect(visible()).toEqual([['Progress', 'progress'], ['Second failure', 'error'], ['Queued 2/2', 'progress']])
    dismiss()
    expect(visible()).toEqual([])
  })

  it('retains legacy notifications for 3 and 8 seconds and starts queued timers on display', () => {
    const { notify, notifyError, start, dismiss } = store.api
    notify('')
    notifyError('')
    expect(visible()).toEqual([])
    start('a', 'A')
    start('b', 'B')
    notifyError('Error')
    notify('Success')
    advance(7999)
    expect(visible()).toEqual([['A', 'progress'], ['B', 'progress'], ['Error', 'error']])
    advance(1)
    expect(visible().at(-1)).toEqual(['Success', 'note'])
    advance(2999)
    expect(visible()).toHaveLength(3)
    advance(1)
    expect(visible()).toHaveLength(2)
    dismiss()
    expect(visible()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('offers a free slot to queued progress and failures before queued success', () => {
    const { start, notify, fail, dismiss } = store.api
    start('a', 'A')
    start('b', 'B')
    start('c', 'C')
    notify('Queued success')
    fail('d', 'Queued failure', { persistent: true })
    start('e', 'Queued progress')
    dismiss('c')
    expect(visible().at(-1)).toEqual(['Queued failure', 'error'])
    dismiss('d')
    expect(visible().at(-1)).toEqual(['Queued progress', 'progress'])
    dismiss('e')
    expect(visible().at(-1)).toEqual(['Queued success', 'note'])
  })

  it('pauses only the interacted-with toast and resumes its remaining time across repeated pauses', () => {
    store.api.succeed('hovered', 'Hover')
    store.api.succeed('focused', 'Focus')
    store.api.notify('Unpaused')
    advance(1000)
    store.pause('hovered', true)
    store.pause('focused', true)
    advance(3000)
    expect(visible()).toHaveLength(2)
    store.pause('hovered', false)
    advance(1500)
    store.pause('hovered', true)
    advance(5000)
    store.pause('hovered', false)
    store.pause('focused', false)
    advance(499)
    expect(visible()).toHaveLength(2)
    advance(1)
    expect(visible()).toEqual([['Focus', 'note']])
    advance(1500)
    expect(visible()).toEqual([])
  })
})
