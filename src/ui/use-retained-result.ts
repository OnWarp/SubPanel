import { useState } from 'react'

/** Keep the last settled page while its replacement is in flight. */
export function useRetainedResult<T>(value: T | undefined, pending: boolean) {
  const [previous, setPrevious] = useState<T>()
  if (!pending && previous !== value) setPrevious(value)
  return pending ? previous : value
}
