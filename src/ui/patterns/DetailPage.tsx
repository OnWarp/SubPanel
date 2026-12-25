import type { ComponentProps, ReactNode } from 'react'
import { DetailList } from '../DetailList'
import { PageContainer } from '../PageContainer'
import { PageHeader } from '../PageHeader'

export function DetailPage({ title, back, status, actions, navigation, children, className }: {
  title: string
  back: ReactNode
  status?: ReactNode
  actions?: ReactNode
  navigation?: ReactNode
  children: ReactNode
  className?: string
}) {
  return <PageContainer width="detail">
    <div className={['page-stack', 'detail-page', className].filter(Boolean).join(' ')}>
      <PageHeader title={title} leading={back} status={status} actions={actions} navigation={navigation} placement="inline" />
      {children}
    </div>
  </PageContainer>
}

export function DetailAttributes({ items, empty = '暂无属性' }: {
  items: ComponentProps<typeof DetailList>['items']
  empty?: ReactNode
}) {
  return items.length ? <DetailList items={items} /> : <p className="sp-form-hint">{empty}</p>
}
