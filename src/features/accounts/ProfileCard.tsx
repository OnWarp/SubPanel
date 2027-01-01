import type { ReactNode } from 'react'
import { Avatar } from '../../ui/Avatar'
import type { AccountProfile } from '../../app/api'
import { Section } from '../../ui/Section'
import { StatusBadge } from '../../ui/StatusBadge'
import { formatProfileDate } from './profile'

export function ProfileCard({ profile, actions }: { profile: AccountProfile; actions?: ReactNode }) {
  const admin = profile.user.role === 'admin'
  const roleLabel = profile.user.role === 'admin' ? '管理员' : '用户'
  if (admin) return (
    <Section title="个人资料" actions={actions}>
      <div className="account-identity">
        <Avatar className="profile-avatar" src={profile.avatar.url} size={56} />
        <div className="profile-card-name">
          <strong translate="no">{profile.user.display_name || profile.user.username}</strong>
          <StatusBadge tone="warning" size="sm">{roleLabel}</StatusBadge>
        </div>
      </div>
      <dl className="account-profile-fields">
        <div><dt>用户名</dt><dd translate="no">{profile.user.username}</dd></div>
        <div><dt>注册时间</dt><dd>{formatProfileDate(profile.user.createdAt)}</dd></div>
        <div className="account-profile-mail">
          <dt>邮箱</dt>
          <dd translate="no" tabIndex={profile.user.email ? 0 : undefined}>{profile.user.email ?? '未绑定'}</dd>
        </div>
        <div><dt>邮箱状态</dt><dd>{profile.user.emailVerifiedAt ? '已验证' : profile.emailBound ? '未验证' : '未绑定'}</dd></div>
      </dl>
    </Section>
  )
  return (
    <section className="object-card profile-layout" aria-label="账户资料">
      <Avatar className="profile-avatar" src={profile.avatar.url} size={56} />
      <div className="profile-card-main">
        <div className="profile-card-name">
          <strong translate="no">{profile.user.username}</strong>
          <StatusBadge tone="info" size="sm">
            {roleLabel}
          </StatusBadge>
        </div>
        <dl className="key-value-rows">
          <div>
            <dt>邮箱</dt>
            <dd>{profile.emailBound ? profile.user.email : '未绑定'}</dd>
          </div>
          <div>
            <dt>注册时间</dt>
            <dd>{formatProfileDate(profile.user.createdAt)}</dd>
          </div>
        </dl>
      </div>
    </section>
  )
}
