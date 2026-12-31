import { Avatar } from '../../ui/Avatar'
import type { AccountProfile } from '../../app/api'
import { StatusBadge } from '../../ui/StatusBadge'
import { formatProfileDate } from './profile'

export function ProfileCard({ profile }: { profile: AccountProfile }) {
  const roleLabel = profile.user.role === 'admin' ? '管理员' : '用户'
  return (
    <section className="object-card profile-layout" aria-label="账户资料">
      <Avatar className="profile-avatar" src={profile.avatar.url} size={56} />
      <div className="profile-card-main">
        <div className="profile-card-name">
          <strong translate="no">{profile.user.role === 'admin' ? profile.user.display_name || profile.user.username : profile.user.username}</strong>
          <StatusBadge tone={profile.user.role === 'admin' ? 'warning' : 'info'} size="sm">
            {roleLabel}
          </StatusBadge>
        </div>
        <dl className="key-value-rows">
          {profile.user.role === 'admin' && <div>
            <dt>用户名</dt>
            <dd>{profile.user.username}</dd>
          </div>}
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
