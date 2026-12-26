import { defaultHomeShortcuts, validateHomeShortcutItems } from './home-shortcuts.js'
import { defaultUserMobileNavigation, isValidUserMobileNavigation } from './user-mobile-navigation.js'

/** Optimistic-lock row in `system_settings`. Missing means revision 0. */
export const USER_SETTINGS_REVISION_KEY = 'user_settings_revision'

export const subscriptionLinkMessage = '启用订阅页时至少保留一种链接展示方式'

export const userMailItemOptions = [
  { value: 'user_plan.expiring', label: '套餐即将到期' },
  { value: 'user_plan.assigned', label: '发放套餐' },
  { value: 'user_plan.redeemed', label: '兑换套餐' },
  { value: 'user_plan.revoked', label: '撤销套餐' },
] as const

export const nodeViewOptions = [
  { value: 'all', label: '全部节点' },
  { value: 'subscriptions', label: '按订阅' },
] as const

/** Code default when `share_settings` is absent. Not a redeem switch. */
export const defaultShareSettingsSummary = {
  enabled: true,
  createAllowed: true,
  maxSharesPerSubscription: 5,
  maxActiveSharesPerUser: 20,
  maxValidityDays: 90,
} as const

export const mailCredentialKeys = [
  'mail_provider',
  'mail_from',
  'mail_smtp_host',
  'mail_smtp_port',
  'mail_smtp_user',
  'mail_smtp_pass',
  'mail_resend_api_key',
] as const

export const userSettingsSections = [
  { id: 'navigation', label: '导航', anchor: 'user-settings-navigation' },
  { id: 'home', label: '首页', anchor: 'user-settings-home' },
  { id: 'subscriptions', label: '订阅', anchor: 'user-settings-subscriptions' },
  { id: 'nodes', label: '节点', anchor: 'user-settings-nodes' },
  { id: 'mine', label: '个人中心', anchor: 'user-settings-mine' },
] as const

export type UserSettingsSectionId = (typeof userSettingsSections)[number]['id']
export type UserSettingVerb = 'show_entry' | 'enable_page' | 'allow_action'
export type UserSettingGroup = 'primary' | 'shared' | 'related'
export type UserSettingStorage =
  | 'system_settings'
  | 'user_navigation_settings'
  | 'home_shortcuts_settings'
  | 'subscription_platform_settings'
  | 'domain_bindings'
  | 'notification_targets'
  | 'notification_rules'
export type UserSettingScope = 'site'
export type SettingOption = { value: string; label: string }
export type UserSettingControl =
  | { type: 'switch' }
  | { type: 'select'; options: readonly SettingOption[] }
  | { type: 'multi_select'; options: readonly SettingOption[] }
  | { type: 'readonly_list' }
  | { type: 'readonly_status' }

export type UserSettingDependency = {
  key: string
  reason: string
}

export type UserSettingDefinition = {
  key: string
  section: UserSettingsSectionId
  group: UserSettingGroup
  label: string
  description?: string
  verb?: UserSettingVerb
  control: UserSettingControl
  defaultValue: unknown
  storage: UserSettingStorage
  /** Stage 1 writes scalars only. Complex editors stay on their current pages. */
  writable: boolean
  /** True when this key did not exist before this consolidation. */
  added: boolean
  legacy?: boolean
  scope: UserSettingScope
  dependsOn?: readonly UserSettingDependency[]
  manageHref?: string
  manageLabel?: string
  /** Inline link on the field. Otherwise the section collects one link per href. */
  linkPlacement?: 'inline' | 'group'
  stageNote?: string
}

const showEntry = 'show_entry' as const
const enablePage = 'enable_page' as const
const allowAction = 'allow_action' as const

export const userSettingDefinitions: readonly UserSettingDefinition[] = [
  {
    key: 'user_mobile_navigation',
    section: 'navigation',
    group: 'primary',
    label: '移动端底栏',
    description: '仅移动端底栏，桌面侧栏不受影响',
    verb: showEntry,
    control: { type: 'readonly_list' },
    defaultValue: [...defaultUserMobileNavigation],
    storage: 'user_navigation_settings',
    writable: false,
    added: false,
    scope: 'site',
  },
  {
    key: 'user_settings.home.show_notices',
    section: 'home',
    group: 'primary',
    label: '显示公告',
    description: '关闭仅隐藏首页公告',
    verb: showEntry,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
    manageHref: '/operations/notices',
    manageLabel: '管理公告',
    linkPlacement: 'inline',
  },
  {
    key: 'user_settings.home.show_subscription_summary',
    section: 'home',
    group: 'primary',
    label: '显示订阅摘要',
    description: '仅当前用户的套餐',
    verb: showEntry,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
  },
  {
    key: 'home_shortcuts',
    section: 'home',
    group: 'primary',
    label: '快捷入口',
    description: '外链须为 HTTPS 地址',
    verb: showEntry,
    control: { type: 'readonly_list' },
    defaultValue: defaultHomeShortcuts.map(item => ({ ...item })),
    storage: 'home_shortcuts_settings',
    writable: false,
    added: false,
    scope: 'site',
  },
  {
    key: 'user_settings.subscriptions.page_enabled',
    section: 'subscriptions',
    group: 'primary',
    label: '启用订阅页',
    description: '至少保留一种链接展示',
    verb: enablePage,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
  },
  {
    key: 'user_settings.subscriptions.show_aggregate',
    section: 'subscriptions',
    group: 'primary',
    label: '显示聚合链接',
    description: '隐藏不影响链接本身',
    verb: showEntry,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
  },
  {
    key: 'user_settings.subscriptions.show_per_plan',
    section: 'subscriptions',
    group: 'primary',
    label: '显示各套餐独立链接',
    description: '隐藏不影响原地址',
    verb: showEntry,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
  },
  {
    key: 'subscription_platforms',
    section: 'subscriptions',
    group: 'related',
    label: '客户端类型',
    description: '关闭后不在订阅页展示',
    verb: showEntry,
    control: { type: 'readonly_list' },
    defaultValue: [],
    storage: 'subscription_platform_settings',
    writable: false,
    added: false,
    scope: 'site',
    manageHref: '/system/distribution',
    manageLabel: '管理平台',
    linkPlacement: 'inline',
  },
  {
    key: 'subscription_primary_domain',
    section: 'subscriptions',
    group: 'related',
    label: '订阅主域',
    description: '本页只展示，不编辑',
    control: { type: 'readonly_status' },
    defaultValue: { hostname: null, origin: null, verified: false, enabled: false },
    storage: 'domain_bindings',
    writable: false,
    added: false,
    scope: 'site',
    manageHref: '/system/distribution',
    manageLabel: '管理订阅域名',
    linkPlacement: 'inline',
  },
  {
    key: 'primary_subscription_domain_id',
    section: 'subscriptions',
    group: 'related',
    label: '遗留订阅主域键',
    description: '已停用',
    control: { type: 'readonly_status' },
    defaultValue: null,
    storage: 'system_settings',
    writable: false,
    added: false,
    legacy: true,
    scope: 'site',
  },
  {
    key: 'share_settings',
    section: 'subscriptions',
    group: 'related',
    label: '分享设置',
    description: '分享策略，非套餐兑换',
    control: { type: 'readonly_status' },
    defaultValue: { ...defaultShareSettingsSummary },
    storage: 'system_settings',
    writable: false,
    added: false,
    scope: 'site',
    manageHref: '/system/distribution',
    manageLabel: '管理分享',
    linkPlacement: 'inline',
  },
  {
    key: 'user_settings.nodes.page_enabled',
    section: 'nodes',
    group: 'primary',
    label: '启用节点页',
    description: '关闭后入口隐藏，客户端更新不受影响',
    verb: enablePage,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
  },
  {
    key: 'user_settings.nodes.default_view',
    section: 'nodes',
    group: 'primary',
    label: '默认视图',
    description: '平铺为全部节点，分组为按订阅',
    control: { type: 'select', options: nodeViewOptions },
    defaultValue: 'all',
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
    dependsOn: [{ key: 'user_settings.nodes.page_enabled', reason: '节点页已关闭，默认视图会保留，重新启用后恢复' }],
  },
  {
    key: 'user_settings.nodes.allow_view_switch',
    section: 'nodes',
    group: 'primary',
    label: '允许用户切换视图',
    verb: allowAction,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
    dependsOn: [{ key: 'user_settings.nodes.page_enabled', reason: '节点页已关闭，切换许可会保留，重新启用后恢复' }],
  },
  {
    key: 'user_settings.mine.show_subscription_summary',
    section: 'mine',
    group: 'primary',
    label: '显示订阅摘要',
    description: '仅个人中心摘要',
    verb: showEntry,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
  },
  {
    key: 'user_settings.mine.show_redeem_entry',
    section: 'mine',
    group: 'primary',
    label: '显示兑换入口',
    verb: showEntry,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
    dependsOn: [{ key: 'user_settings.redeem_allowed', reason: '全站已不允许兑换，入口会隐藏；重新允许后恢复此处选择' }],
    manageHref: '/delivery/redemptions',
    manageLabel: '管理兑换码',
    linkPlacement: 'inline',
  },
  {
    key: 'user_settings.mine.show_app_download_entry',
    section: 'mine',
    group: 'primary',
    label: '显示应用下载入口',
    description: '全站下载关闭时一并隐藏',
    verb: showEntry,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
    dependsOn: [{ key: 'show_app_downloads', reason: '全站应用下载已关闭，入口会隐藏；重新启用后恢复此处选择' }],
  },
  {
    key: 'user_settings.mine.show_notification_prefs_entry',
    section: 'mine',
    group: 'primary',
    label: '显示通知偏好入口',
    description: '不改变已保存偏好',
    verb: showEntry,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
  },
  {
    key: 'user_settings.redeem_allowed',
    section: 'mine',
    group: 'shared',
    label: '允许兑换套餐',
    description: '关闭后拒绝兑换且不消耗次数，入口同步隐藏',
    verb: allowAction,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
    manageHref: '/delivery/redemptions',
    manageLabel: '管理兑换码',
    linkPlacement: 'group',
  },
  {
    key: 'show_app_downloads',
    section: 'mine',
    group: 'shared',
    label: '启用应用下载',
    description: '关闭后隐藏全部下载入口',
    verb: allowAction,
    control: { type: 'switch' },
    defaultValue: true,
    storage: 'system_settings',
    writable: true,
    added: false,
    scope: 'site',
    manageHref: '/catalog/apps',
    manageLabel: '管理应用',
    linkPlacement: 'group',
  },
  {
    key: 'user_settings.user_mail_enabled',
    section: 'mine',
    group: 'shared',
    label: '允许用户接收通知邮件',
    description: '身份验证邮件不受此开关影响',
    verb: allowAction,
    control: { type: 'switch' },
    defaultValue: false,
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
    manageHref: '/system/mail',
    manageLabel: '管理邮件',
    linkPlacement: 'group',
  },
  {
    key: 'user_settings.user_mail_items',
    section: 'mine',
    group: 'shared',
    label: '允许的通知项',
    description: '关闭的项在偏好页隐藏，已选保留',
    verb: allowAction,
    control: { type: 'multi_select', options: userMailItemOptions },
    defaultValue: [],
    storage: 'system_settings',
    writable: true,
    added: true,
    scope: 'site',
    dependsOn: [{ key: 'user_settings.user_mail_enabled', reason: '用户通知邮件已关闭，已选项目会保留，重新开启后恢复' }],
  },
  {
    key: 'notifications_enabled',
    section: 'mine',
    group: 'related',
    label: '管理端通知总开关',
    description: '管理通知，非用户邮件',
    control: { type: 'readonly_status' },
    defaultValue: false,
    storage: 'system_settings',
    writable: false,
    added: false,
    scope: 'site',
    manageHref: '/system/notifications',
    manageLabel: '管理通知',
    linkPlacement: 'group',
  },
  {
    key: 'notification_targets',
    section: 'mine',
    group: 'related',
    label: '通知目标',
    description: '目标启用后方可入队',
    control: { type: 'readonly_status' },
    defaultValue: { total: 0, enabled: 0 },
    storage: 'notification_targets',
    writable: false,
    added: false,
    scope: 'site',
  },
  {
    key: 'notification_rules',
    section: 'mine',
    group: 'related',
    label: '通知规则',
    description: '规则启用且为即时模式方可入队',
    control: { type: 'readonly_status' },
    defaultValue: { total: 0, enabled: 0 },
    storage: 'notification_rules',
    writable: false,
    added: false,
    scope: 'site',
  },
  ...mailCredentialKeys.map((key): UserSettingDefinition => ({
    key,
    section: 'mine',
    group: 'related',
    label: mailCredentialLabel(key),
    description: '仅登记写入状态，不回显凭据',
    control: { type: 'readonly_status' },
    defaultValue: { present: false },
    storage: 'system_settings',
    writable: false,
    added: false,
    scope: 'site',
    manageHref: '/system/mail',
    manageLabel: '管理邮件',
    linkPlacement: 'group',
  })),
]

export const userSettingsByKey = new Map(userSettingDefinitions.map(definition => [definition.key, definition]))

export type UserSettingSource = 'default' | 'stored' | 'invalid'

export type UserSettingFieldState = {
  value: unknown
  source: UserSettingSource
  detail?: Record<string, unknown>
}

export type UserSettingsDocument = {
  schemaVersion: 1
  revision: number
  fields: Record<string, UserSettingFieldState>
}

export type UserSettingsUpdate =
  | { ok: true; changes: Record<string, unknown> }
  | { ok: false; message: string; fieldErrors: Record<string, string[]> }

function mailCredentialLabel(key: (typeof mailCredentialKeys)[number]): string {
  switch (key) {
    case 'mail_provider': return '邮件服务商'
    case 'mail_from': return '发件人'
    case 'mail_smtp_host': return 'SMTP 主机'
    case 'mail_smtp_port': return 'SMTP 端口'
    case 'mail_smtp_user': return 'SMTP 用户名'
    case 'mail_smtp_pass': return 'SMTP 密码'
    case 'mail_resend_api_key': return 'Resend API Key'
  }
}

export function dependencyBlock(definition: UserSettingDefinition, values: Record<string, unknown>): string | null {
  for (const rule of definition.dependsOn ?? []) {
    if (values[rule.key] !== true) return rule.reason
  }
  return null
}

export function subscriptionLinksMissing(values: Record<string, unknown>): boolean {
  return values['user_settings.subscriptions.page_enabled'] === true
    && values['user_settings.subscriptions.show_aggregate'] !== true
    && values['user_settings.subscriptions.show_per_plan'] !== true
}

/** User-facing effective configuration: only the fields the user pages render (plan §4.3). */
export type UserEffectiveSettings = {
  revision: number
  subscriptions: {
    pageEnabled: boolean
    showAggregate: boolean
    showPerPlan: boolean
  }
  nodes: {
    pageEnabled: boolean
    defaultView: 'all' | 'subscriptions'
    allowViewSwitch: boolean
  }
  mine: {
    showSubscriptionSummary: boolean
    showRedeemEntry: boolean
    showAppDownloadEntry: boolean
    showNotificationPrefsEntry: boolean
    redeemAllowed: boolean
    appDownloadsEnabled: boolean
    userMailEnabled: boolean
    userMailItems: readonly string[]
  }
}

export function effectiveUserSettings(values: Record<string, unknown>, revision: number): UserEffectiveSettings {
  const defaultView = values['user_settings.nodes.default_view'] === 'subscriptions' ? 'subscriptions' : 'all'
  const redeemAllowed = values['user_settings.redeem_allowed'] !== false
  const appDownloadsEnabled = values['show_app_downloads'] !== false
  const userMailItems = Array.isArray(values['user_settings.user_mail_items'])
    ? (values['user_settings.user_mail_items'] as unknown[]).filter((item): item is string => typeof item === 'string')
    : []
  return {
    revision,
    subscriptions: {
      pageEnabled: values['user_settings.subscriptions.page_enabled'] === true,
      showAggregate: values['user_settings.subscriptions.show_aggregate'] === true,
      showPerPlan: values['user_settings.subscriptions.show_per_plan'] === true,
    },
    nodes: {
      pageEnabled: values['user_settings.nodes.page_enabled'] === true,
      defaultView,
      allowViewSwitch: values['user_settings.nodes.allow_view_switch'] === true,
    },
    mine: {
      showSubscriptionSummary: values['user_settings.mine.show_subscription_summary'] === true,
      showRedeemEntry: values['user_settings.mine.show_redeem_entry'] === true && redeemAllowed,
      showAppDownloadEntry: values['user_settings.mine.show_app_download_entry'] === true && appDownloadsEnabled,
      showNotificationPrefsEntry: values['user_settings.mine.show_notification_prefs_entry'] === true,
      redeemAllowed,
      appDownloadsEnabled,
      userMailEnabled: values['user_settings.user_mail_enabled'] === true,
      userMailItems,
    },
  }
}

export function sameSettingValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function pushError(fieldErrors: Record<string, string[]>, key: string, message: string) {
  const list = fieldErrors[key] ?? []
  if (!list.includes(message)) list.push(message)
  fieldErrors[key] = list
}

function canonicalChange(definition: UserSettingDefinition, value: unknown): { value?: unknown; error?: string } {
  if (definition.key === 'user_mobile_navigation') {
    if (!isValidUserMobileNavigation(value)) return { error: '入口必须是导航注册表中的 id，2–5 个且“我的”在末位' }
    return { value }
  }
  if (definition.key === 'home_shortcuts') {
    if (!validateHomeShortcutItems(value)) return { error: '快捷入口的目标必须存在于注册表，外链必须是无凭据的 HTTPS 地址' }
    return { value }
  }
  switch (definition.control.type) {
    case 'switch':
      if (typeof value !== 'boolean') return { error: '请使用开关值' }
      return { value }
    case 'select':
      if (typeof value !== 'string' || !definition.control.options.some(option => option.value === value)) {
        return { error: '请选择有效选项' }
      }
      return { value }
    case 'multi_select': {
      const allowed = new Set(definition.control.options.map(option => option.value))
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !allowed.has(item))) {
        return { error: '通知项必须存在于清单' }
      }
      if (new Set(value).size !== value.length) return { error: '通知项不能重复' }
      return { value: [...value].sort() }
    }
    default:
      return { error: '该设置当前只读' }
  }
}

export function prepareUserSettingsUpdate(current: Record<string, unknown>, patch: Record<string, unknown>): UserSettingsUpdate {
  const fieldErrors: Record<string, string[]> = {}
  const changes: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    const definition = userSettingsByKey.get(key)
    if (!definition) {
      pushError(fieldErrors, key, '未知设置')
      continue
    }
    const checked = canonicalChange(definition, value)
    if (checked.error) {
      pushError(fieldErrors, key, checked.error)
      continue
    }
    if (!definition.writable) {
      pushError(fieldErrors, key, '该设置当前只读，请在用户端设置页对应分区的编辑器中修改')
      continue
    }
    if (!sameSettingValue(checked.value, current[key])) changes[key] = checked.value
  }
  const merged = { ...current, ...changes }
  if (subscriptionLinksMissing(merged)) {
    pushError(fieldErrors, 'user_settings.subscriptions.show_aggregate', subscriptionLinkMessage)
    pushError(fieldErrors, 'user_settings.subscriptions.show_per_plan', subscriptionLinkMessage)
  }
  const messages = Object.values(fieldErrors).flat()
  if (messages.length > 0) {
    return { ok: false, message: messages[0] ?? '输入校验失败', fieldErrors }
  }
  return { ok: true, changes }
}
