import type { UserSettingsSectionId } from './user-settings-registry.js'

/**
 * Stage 5 旧入口登记 (plan §5): every pre-consolidation admin entry, where it
 * stored its value, which pages referenced it, which server code consumed it,
 * and what actually happened when it was never configured. Migration keeps the
 * existing keys and only replaces the admin entry; each row's targetHref is the
 * section of 系统设置 → 用户端设置 that now owns the entry.
 */
export type LegacyUserEntry = {
  id: string
  label: string
  /** Old admin entry point (tab, query alias or page control). */
  oldEntry: string
  /** Storage: table/key or system_settings key. */
  storage: string
  /** Admin/user pages that referenced the entry. */
  referencingPages: readonly string[]
  /** Server endpoints/functions that read the value. */
  serverConsumers: readonly string[]
  /** Effective behavior when the key was never configured (pre-upgrade). */
  missingBehavior: string
  /** Unified-page section that now owns the entry. */
  targetSection: UserSettingsSectionId
  targetHref: string
  /** When several old entries wrote the same value, the single key they merged into. */
  mergedInto?: string
  note?: string
}

export const legacyUserEntries: readonly LegacyUserEntry[] = [
  {
    id: 'user-navigation',
    label: '移动端底栏（用户导航）',
    oldEntry: '/system/user-navigation（已移除「用户导航」页签；仅保留路由跳转与 ?section=user-navigation 别名，老书签不断链）',
    storage: 'user_navigation_settings 表，key = user_mobile_navigation（schema_version + revision + items_json）',
    referencingPages: ['/system/user-navigation（路由已重定向，页签已移除）', '系统设置 → 用户端设置 → 导航分区的底栏编辑器'],
    serverConsumers: [
      'GET/PUT /api/admin/system/user-navigation（system_user_navigation_list/update）',
      'GET /api/user/navigation（getUserNavigation）',
      'readUserMobileNavigation（底栏与目录回退）',
    ],
    missingBehavior: '默认底栏 home、subscriptions、nodes、me（defaultUserMobileNavigation），revision 0',
    targetSection: 'navigation',
    targetHref: '/system/user-settings#user-settings-navigation',
    note: '已保留原键原表；合并入口后系统设置页签移除「用户导航」，旧地址仅经 SystemPage 别名跳转到导航分区（UserSettingsSection 锚点滚动）。显式勾选与自定义顺序原样保留。管理端入口只剩 用户端设置 → 导航分区；编辑器仍走原接口 GET/PUT /api/admin/system/user-navigation。',
  },
  {
    id: 'home-shortcuts',
    label: '首页快捷入口',
    oldEntry: '?section=home-shortcuts / ?tab=home-shortcuts（已并入首页分区编辑器）',
    storage: 'home_shortcuts_settings 表，key = home_shortcuts（schema_version + revision + items_json）',
    referencingPages: ['系统设置 → 用户端设置 → 首页分区的快捷入口编辑器'],
    serverConsumers: [
      'GET/PUT /api/admin/system/home-shortcuts（system_home_shortcuts_list/update）',
      'GET /api/me/home-shortcuts（getUserHomeShortcuts + filterVisibleShortcuts 服务端过滤）',
    ],
    missingBehavior: 'defaultHomeShortcuts（内置入口，空列表以外的缺省），revision 0；缺表/坏值时用户端显示空列表以外的默认值',
    targetSection: 'home',
    targetHref: '/system/user-settings#user-settings-home',
    note: '已保留原键原表；空列表与自定义顺序按原值保留。内部目标仍校验快捷入口注册表，外链仍须无凭据 HTTPS。',
  },
  {
    id: 'app-downloads',
    label: '用户端显示客户端下载板块',
    oldEntry: '/catalog/apps（客户端下载页）的「用户端显示」开关',
    storage: 'system_settings 表，key = show_app_downloads',
    referencingPages: ['/catalog/apps 的 AppDownloadsSection', '系统设置 → 用户端设置 → 个人中心分区「启用应用下载」'],
    serverConsumers: [
      'GET/PUT /api/admin/system/app-downloads（system_app_downloads_list/update）',
      'getShowAppDownloads（首页快捷入口过滤、我的页、用户应用列表、用户导航 modules）',
    ],
    missingBehavior: '开启（true）——未配置时用户端照常显示下载入口',
    targetSection: 'mine',
    targetHref: '/system/user-settings#user-settings-mine',
    mergedInto: 'show_app_downloads',
    note: '两处入口原本写同一键，已归并为个人中心分区的一行；沿用已有键不迁移。展示入口（个人中心下载入口 user_settings.mine.show_app_download_entry）与全站开关（本键）保留各自语义。阶段④已合入：个人中心目录入口随 mine 开关 ∧ 全站开关联动隐藏。',
  },
  {
    id: 'subscription-links',
    label: '订阅页与链接展示',
    oldEntry: '无旧管理入口——订阅页与聚合/独立链接此前始终展示',
    storage: 'system_settings 新键 user_settings.subscriptions.page_enabled / show_aggregate / show_per_plan',
    referencingPages: ['系统设置 → 用户端设置 → 订阅分区'],
    serverConsumers: [
      'GET /api/user/settings（effectiveUserSettings）',
      'requireUserPageEnabled（订阅页关闭时 /api/user/subscription* 拒绝读取）',
      '订阅页渲染（聚合/独立链接展示与复制入口）',
    ],
    missingBehavior: '三键缺失时均按开启处理，即升级前行为；隐藏链接只影响展示，原地址有效期与授权规则不变',
    targetSection: 'subscriptions',
    targetHref: '/system/user-settings#user-settings-subscriptions',
    note: 'page_enabled 是「启用页面」（操作），show_aggregate/show_per_plan 是「显示入口」，两处同名概念保留各自语义。',
  },
  {
    id: 'node-page',
    label: '节点页与视图',
    oldEntry: '无旧管理入口——节点页与视图此前始终可用',
    storage: 'system_settings 新键 user_settings.nodes.page_enabled / default_view / allow_view_switch',
    referencingPages: ['系统设置 → 用户端设置 → 节点分区'],
    serverConsumers: [
      'GET /api/user/settings（effectiveUserSettings）',
      'requireUserPageEnabled（节点页关闭时 /api/user/nodes* 拒绝读取）',
      '节点页默认视图与视图切换',
    ],
    missingBehavior: '三键缺失时节点页开启、默认全部节点、允许切换，即升级前行为；关闭页后直达给返回首页入口，订阅客户端仍可更新',
    targetSection: 'nodes',
    targetHref: '/system/user-settings#user-settings-nodes',
  },
  {
    id: 'mine-entries',
    label: '个人中心四个展示入口（订阅摘要/兑换/应用下载/通知偏好）',
    oldEntry: '无旧管理入口——个人中心此前始终展示订阅摘要、兑换入口、应用下载入口与通知设置入口',
    storage: 'system_settings 新键 user_settings.mine.show_subscription_summary / show_redeem_entry / show_app_download_entry / show_notification_prefs_entry',
    referencingPages: ['/me（MinePage 常用功能目录与设置目录、套餐概览卡片）', '首页服务摘要的兑换按钮（HomePage）', '系统设置 → 用户端设置 → 个人中心分区'],
    serverConsumers: [
      'GET /api/user/settings（effectiveUserSettings 集中计算 mine 分区）',
      'MinePage 渲染（四开关缺省全开、加载失败 fail-open；兑换入口再 ∧ user_settings.redeem_allowed，下载入口再 ∧ show_app_downloads）',
      'HomePage 服务摘要兑换按钮（∧ redeemAllowed）',
    ],
    missingBehavior: '四键缺失时全部展示，即升级前个人中心呈现；关闭某入口只影响展示，编辑资料/修改密码/退出登录始终可达',
    targetSection: 'mine',
    targetHref: '/system/user-settings#user-settings-mine',
    note: '阶段④合入后接线生效；四键为新键，无旧值可迁移，缺省即升级前行为。展示开关与全站策略（兑换/下载）保留各自语义。',
  },
  {
    id: 'redeem-allowed',
    label: '允许兑换套餐（全站策略）',
    oldEntry: '无更早的旧入口——键自阶段①起登记于个人中心分区「公共功能」组，阶段④前仅作入口显隐依赖、无服务端门闩',
    storage: 'system_settings 表，key = user_settings.redeem_allowed',
    referencingPages: ['系统设置 → 用户端设置 → 个人中心分区「公共功能」组', '个人中心/首页/我的套餐/套餐详情/订阅页的兑换入口（随开关隐藏）'],
    serverConsumers: [
      'requireRedeemAllowed（worker/system/user-settings.ts，缺表/缺行/非法值回退允许）',
      'POST /api/me/redeem、POST /api/me/plans/redeem、POST /api/me/plans/redeem/preview 首行调用，位于限流器 limitPlanRedeem 之前——禁用期间 403 REDEEM_DISABLED 且不消耗兑换次数',
      'effectiveUserSettings（mine.showRedeemEntry ∧ redeemAllowed）',
    ],
    missingBehavior: '缺省允许（true）；阶段④前即使显式关闭，兑换请求仍被受理（开关只隐藏入口）——升级后关闭才真正拒绝请求',
    targetSection: 'mine',
    targetHref: '/system/user-settings#user-settings-mine',
    note: '沿用已有键不迁移；阶段④补上服务端门闩。显式关闭按原值保留，关闭期间不消耗兑换码次数，重新允许后按原规则校验。',
  },
  {
    id: 'user-mail',
    label: '允许用户接收通知邮件 + 允许的通知项',
    oldEntry: '无更早的旧入口——两键自阶段①起登记于个人中心分区「公共功能」组，阶段④前「当前没有用户邮件发送路径」',
    storage: 'system_settings 表，key = user_settings.user_mail_enabled / user_settings.user_mail_items；阶段④新表 user_mail_preferences、user_mail_outbox（迁移 0059_user_mail.sql）存用户偏好与投递记录',
    referencingPages: ['系统设置 → 用户端设置 → 个人中心分区「公共功能」组', '/me/notifications 的通知邮件偏好（MailPreferences，阶段④嵌入）'],
    serverConsumers: [
      'worker/notifications/user-mail.ts（投递前重新判断总开关 ∧ 允许通知项 ∧ 用户未 opt-out；身份验证邮件不走此开关）',
      'GET/PUT /api/me/mail-preferences（readUserMailView / saveUserMailOptOut，用户偏好页只列管理员当前允许的项）',
      'effectiveUserSettings（mine.userMailEnabled / userMailItems）',
      'user_mail_items 四项按注册表 userMailItemOptions 原样接线（user_plan.expiring / assigned / redeemed / revoked）',
    ],
    missingBehavior: '总开关缺省关闭（false）、通知项缺省空列表——即升级前「无用户邮件发送路径」的现状；关闭总开关时已选通知项保留，重新开启后恢复',
    targetSection: 'mine',
    targetHref: '/system/user-settings#user-settings-mine',
    note: '两键与两张新表均为阶段①登记键/阶段④新增结构，无旧值搬迁；用户已保存的偏好在隐藏后仍保留，待重新允许后恢复显示。',
  },
]

export const legacyUserEntriesById = new Map(legacyUserEntries.map(entry => [entry.id, entry]))

/**
 * Migration rules (plan §5), applied by stages 1–5:
 * - keep existing storage keys and tables; only the admin entry moves;
 * - explicit closes, empty lists and custom orders are stored values and survive verbatim;
 * - a missing field falls back to the pre-upgrade effective behavior of that deployment
 *   (all new keys default to the old always-on behavior; fresh installs use the plan defaults);
 * - several entries writing one value are merged into a single registry row;
 * - after migration the same user's navigation, links and available actions are compared
 *   before/after upgrade (see the snapshot diff endpoint) before the old entry is switched.
 */
export const legacyMigrationRules = [
  '优先保留已有键，只替换管理入口；确需改键时先迁移已有值',
  '显式关闭、空列表与自定义顺序按原值保留',
  '缺失字段采用升级前该部署的有效行为；新装站点才使用方案建议的导航默认值',
  '多个入口原本写同一值时归并为一行',
  '迁移后对比同一用户升级前后的导航、链接和可用操作，确认一致再切换入口',
  '旧入口改为跳转到对应分区；验证期保留配置快照，回滚按版本恢复',
] as const
