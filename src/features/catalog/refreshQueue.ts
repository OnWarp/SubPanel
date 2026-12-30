// One FIFO per page, including overlapping selections and first refresh after creation.
export function createRefreshQueue() {
  let active = 0
  const waiting: Array<() => void> = []
  async function run(task: () => Promise<void>) {
    if (active >= 3) await new Promise<void>(resolve => waiting.push(resolve))
    else active++
    try {
      await task()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }

  return async function refresh<T extends { id: string }>(
    sources: T[], request: (source: T) => Promise<void>,
    reason: (error: unknown) => string, progress: (completed: number) => void,
  ) {
    const failures = new Map<string, string>()
    let completed = 0
    await Promise.all(sources.map(source => run(async () => {
      try {
        await request(source)
      } catch (error) {
        failures.set(source.id, reason(error))
      }
      progress(++completed)
    })))
    return { failures, succeeded: completed - failures.size }
  }
}
