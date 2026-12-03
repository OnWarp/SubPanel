import type { ReactNode } from 'react'

export function PageContainer({ width = 'list', className, children }: {
  width?: 'list' | 'detail' | 'form'
  className?: string
  children: ReactNode
}) {
  return <div className={className ? `content-scope content-page ${className}` : 'content-scope content-page'} data-width={width}>{children}</div>
}
