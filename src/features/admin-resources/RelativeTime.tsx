import { useState } from 'react'

const formatter = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' })

export function RelativeTime({ value }: { value?: string | null }) {
  const [now] = useState(Date.now)
  if (!value) return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null

  const minutes = (date.getTime() - now) / 60_000
  const distance = Math.abs(minutes)
  const relative = distance < 60 ? formatter.format(Math.round(minutes), 'minute')
    : distance < 1440 ? formatter.format(Math.round(minutes / 60), 'hour')
      : distance < 10_080 ? formatter.format(Math.round(minutes / 1440), 'day')
        : date.toLocaleDateString('zh-CN')

  return <time dateTime={date.toISOString()} title={date.toLocaleString('zh-CN')}>{relative}</time>
}
