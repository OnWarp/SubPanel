import { useEffect, useState } from 'react'

const formatter = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' })

export function RelativeTime({ value, past = false }: { value?: string | null; past?: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!past || !value) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [past, value])
  if (!value) return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null

  const delta = (date.getTime() - now) / 60_000
  const minutes = past ? Math.min(0, delta) : delta
  const distance = Math.abs(minutes)
  const relative = past && distance < 1 ? '刚刚'
    : distance < 60 ? formatter.format(Math.round(minutes), 'minute')
    : distance < 1440 ? formatter.format(Math.round(minutes / 60), 'hour')
      : distance < 10_080 ? formatter.format(Math.round(minutes / 1440), 'day')
        : date.toLocaleDateString('zh-CN')

  return <time dateTime={date.toISOString()} title={date.toLocaleString('zh-CN')}>{relative}</time>
}
