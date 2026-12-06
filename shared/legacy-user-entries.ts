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
    oldEntry: '/system/user-navigation（系统设置 →「用户导航」页签；书签与 ?section=user-navigation 别名）',
    storage: 'user_navigation_settings 表，key = user_mobile_navigation（schema_version + revision + items_json）',
    referencingPages: ['/system/user-navigation 页签（已重定向）', '系统设置 → 用户端设置 → 导航分区的底栏编辑器'],
    serverConsumers: [
      'GET/PUT /api/admin/system/user-navigation（system_user_navigation_list/update）',
      'GET /api/user/navigation（getUserNavigation）',
      'readUserMobileNavigation（底栏与目录回退）',
    ],
    missingBehavior: '默认底栏 home、subscriptions、nodes、me（defaultUserMobileNavigation），revision 0',
    targetSection: 'navigation',
    targetHref: '/system/user-settings#user-settings-navigation',
    note: '已保留原键原表；旧页签与旧地址均跳转到导航分区（SystemPage 别名 + UserSettingsSection 锚点滚动）。显式勾选与自定义顺序原样保留。',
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
    note: '两处入口原本写同一键，已归并为个人中心分区的一行；沿用已有键不迁移。展示入口（个人中心下载入口）与全站开关（本键）保留各自语义。个人中心分区接线属阶段④，入口替换随阶段④合入后补。',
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
