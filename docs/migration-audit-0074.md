# D1 迁移 0074–0080 只读盘点与处置方案

盘点基线为 `origin/main` 的 `5658ac2`。范围为 8 个文件，含两个独立的 0079 文件。生产账本缺登记是简报提供的历史结论。本文的生产结构、行数及登记状态均待协调员复核。此次盘点只读仓库，未连接生产或运行迁移。以下均为提交 Roye 决策的建议。

## 逐文件盘点

### 0074_client_apps.sql

- [SQL](../migrations/0074_client_apps.sql#L7) 创建 `client_apps`，含 `id`、`name`、`platform`、`url`、`description`、`icon_url`、`sort_order`、`enabled`、`created_at`、`updated_at`。创建排序索引 `client_apps_order(sort_order,id)` 和启用索引 `client_apps_enabled(enabled)`。无初始数据。
- 用户下载和后台管理通过 [应用路由](../worker/apps/routes.ts#L69) 访问运营目录。仓库 [按就绪标记选择 D1 或 KV](../worker/apps/repository.ts#L39)，D1 [读取 apps 和 app_platforms](../worker/apps/d1-repository.ts#L78)。旧表缺失对当前下载功能无影响。若仍存在，旧表里的链接也不会经当前接口展示。
- 表和索引均有 `IF NOT EXISTS`。重跑通常保留既有数据，但会在已清理的库重建退役模型，也无法修正同名对象的定义漂移。0075 直接撤销这三个对象。0081–0083 无依赖。
- **建议跳过并登记。** Q1 确认运营目录就绪情况和旧表行数。旧表有行时先核对这些下载项是否已进入运营目录，保留原表并把未覆盖项报 Roye。

### 0075_consolidate_downloads.sql

- [SQL](../migrations/0075_consolidate_downloads.sql#L8) 删除 `client_apps_order`、`client_apps_enabled` 和 `client_apps`，没有把历史行写入 `apps` 或 `app_platforms`。0074 无种子行，后续管理员录入的行仍可能存在。
- 当前下载读写走 [运营目录仓库](../worker/apps/d1-repository.ts#L64)。旧表缺失无影响，存在则只是退役残留。若 D1 已启用但 `apps` 或 `app_platforms` 缺失，运营目录读写会报错，执行 0075 无法修复。
- 三条 `DROP` 都有 `IF EXISTS`。对象已不存在时可重跑为空操作，对象存在时会删除表及其全部数据。0075 依赖的现行替代路径早已存在。0081–0083 未重建这些对象。
- **建议跳过并登记。** Q1 核实旧表状态和 D1/KV 路径。若旧表尚在，登记理由应写明保留退役表，非空且用途未核清时暂缓登记。无须靠执行删除语句达到现行代码兼容。

### 0076_catalog_node_labels.sql

- [SQL](../migrations/0076_catalog_node_labels.sql#L9) 新增 `nodes.region_label`（限定地区枚举，可空）、`region_label_manual`（0/1，默认 0）、`original_name`（可空），以及 `sources.inbound_filter`、`inbound_rename`（可空 JSON 对象）、`last_filtered_count`（可空非负整数）、`last_filtered_names`（可空 JSON 数组）。无显式数据回填，旧行表现为默认 0 或 NULL。
- [目录读取](../worker/catalog/d1-repository.ts#L299) 允许标签和过滤字段为空，写入 [来源](../worker/catalog/d1-repository.ts#L348) 和 [节点](../worker/catalog/d1-repository.ts#L402) 时显式引用新列。缺列会使相应的同步、导入或后台保存失败。列已兼容时支持来源过滤、入站改名、过滤统计和节点地区手工标记。
- 七条 `ADD COLUMN` 都无存在性保护。任一列已存在时直接重放可报重复列，部分状态应逐列核对。0081–0083 未覆盖这些字段。0077 的来源规则在 [目录同步](../worker/catalog/d1-repository.ts#L499) 中使用地区标签做筛选，先核对 0076。
- **建议仅登记。** Q2 核实七列类型、默认值和约束后才可登记。若证实缺列，改选 **增量单独应用**，仅拟定缺列的加法变更。若同名列定义冲突，暂停并报 Roye。

### 0077_plan_nodes.sql

- [SQL](../migrations/0077_plan_nodes.sql#L7) 新增 `plan_definitions.outbound_rename`（可空 JSON 对象）。创建 `plan_node_members(plan_id,node_id,relation,position,origin,created_at,updated_at)`，主键为 `(plan_id,node_id)`，`node_id` 使用延迟外键，建立 `plan_node_members_node` 和 `plan_node_members_plan_relation`。创建 `plan_source_rules(plan_id,source_id,auto_include,regions,created_at,updated_at)`，主键为 `(plan_id,source_id)`，建立 `plan_source_rules_source`。SQL 没有回填。Stage A 曾提供独立的成员、来源规则和地区标签回填（`7de7abd:worker/plans/plan-nodes.ts:337–436`），Stage C 已移除该入口。
- [权限解析](../worker/plans/entitlements.ts#L77) 直接读成员，[出站渲染](../worker/plans/entitlements.ts#L173) 读改名字段，[套餐节点管理](../worker/plans/plan-nodes.ts#L60) 读列及两张新表，[目录同步](../worker/catalog/d1-repository.ts#L499) 用来源规则自动纳入成员。缺表可使套餐节点、订阅解析或目录同步失败。缺改名列会影响套餐管理、写入和相关订阅渲染。结构存在但旧套餐成员未回填时，订阅仍可能漏节点。
- 第一条 `ADD COLUMN` 重跑报错。后续 `CREATE IF NOT EXISTS` 通常只补缺对象，也不能修正现有约束、外键或索引定义。0078 切换到直接成员模型，移除组回退。0082 只通过 `provider_templates.plan_id` 引用 `plan_definitions.id`，对该列或两张新表无 DDL 依赖。0081/0083 无直接依赖。
- **建议仅登记。** Q3 核实结构并检查成员、来源规则覆盖情况。缺兼容结构时改选 **增量单独应用**，仅补已确认缺失的对象。成员覆盖未确认时，空表的创建无法代替历史数据核对，保留阻塞项并报 Roye。

### 0078_drop_node_groups.sql

- [SQL](../migrations/0078_drop_node_groups.sql#L23) 按启用的组、节点和来源，将旧 `delivery_group_order` 中的选择固化成 `subscription_nodes(subscription_id,node_id,position)`，保留既有相同订阅—节点记录。对 `p5_plan_snapshots.config_json` 中数组型 `groupIds`，移除该键，把静态组成员与已有 `nodeIds` 合并去重，并恢复不可变触发器 `p5_plan_snapshots_no_update`。静态转换结合 `group_sources`、`group_nodes` 的显式纳入与排除及 `nodes.source_ids`，不含动态 `match_rules`。它也不负责为 `plan_node_groups` 回填 `plan_node_members`。
- [后半段](../migrations/0078_drop_node_groups.sql#L91) 删除 `entitlement_group_in_use`、`redemption_group_in_use`、`entitlement_version_groups_exist`，重建 `compile_job_created` 使审计详情去掉 `groupId` 且保留 `operation_json IS NULL` 条件，删除 `compile_jobs.group_id`。按文件顺序删除 `delivery_group_order`、`plan_node_groups`、`group_node_order`、`group_nodes`、`group_sources`、`subscription_groups`、`plan_groups`、`groups`，并删除 `system_settings.next_group_id`。
- 当前 [交付订阅](../worker/delivery/d1-repository.ts#L85) 读直接节点，[套餐权限解析](../worker/plans/entitlements.ts#L88) 读直接成员和快照 `nodeIds`。[批量编译任务](../worker/delivery/subscription-batch.ts#L65) 写入时无 `group_id`。旧表残留通常对当前查询无直接影响，但旧组数据未经转换时，现有交付链接、历史套餐快照或套餐成员可能漏节点。若 `group_id` 已缺但 [旧审计触发器](../migrations/0058_compile_job_creation_audit.sql#L4) 仍引用它，编译任务写入可能失败。
- **不可重放。** `INSERT OR IGNORE` 只保留已有配对，不能纠正旧位置。同一节点来自多个组时，原语句未指定插入顺序，先写入的配对决定位置。目标表按订阅与节点去重，位置可以重复，实际顺序也需核对。快照更新只命中剩余数组型 `groupIds`，但组表被删后两段转换引用失效，且 `DROP COLUMN` 无存在性保护。触发器重建和删表会改变历史数据保护及可恢复性。先有 0076/0077 与 Stage A 覆盖证据，再能评估这次切换。0081–0083 没有补做任何组转换。
- **建议仅登记。** Q4 核实目标结构和触发器，且用迁移前备份或当时的核对结果证明交付订阅、历史快照和套餐成员转换完整。若缺任何一类证据、仍有未转换引用或处于部分实施状态，暂停登记并报 Roye。保留旧表和数据，原文件禁止重跑。

### 0079_default_features_always_on.sql

- [SQL](../migrations/0079_default_features_always_on.sql#L6) 只变更数据。把 `notification_channels` 的 `inapp` 从 `enabled=0` 改为 1，把 `notification_policies` 的 `inapp` 且 `priority <> 'required'` 行的 `priority/mode` 设为 `required`，把 `notification_preferences` 的 `inapp` 且 `mode='opt_out'` 行改为 `opt_in`。前三类匹配行的 `updated_at` 固定为 `2026-12-27T00:00:00.000Z`。只删除 Q5 中列出的 11 个键且值恰为 `'false'` 的 `system_settings` 行。原 SQL 不修正已是 `priority='required'` 但 `mode` 不一致的行。
- [核心策略](../worker/notifications/core/policy.ts#L60) 对站内直接返回必达，[发送端](../worker/notifications/core/delivery.ts#L118) 也忽略站内启用标记。[现行用户设置注册表](../shared/user-settings-registry.ts#L89) 已移除这些旧开关，[应用下载路由](../worker/apps/routes.ts#L93) 仍按独立的 `app.download` 权限判断。旧值残留时，当前站内投递和默认入口仍使用现行逻辑，但管理查询、旧客户端或回退旧版本可能看到旧值。通知基础表缺失会影响通知功能，0079 的数据更新无法补表。
- 稳定状态下再次运行通常无匹配行。若期间恢复旧开关或偏好，再跑会重写匹配行、删除配置并覆盖其更新时间，无法逆推出原值。与同号分享删除独立。0081–0083 没有同类更新。
- **建议跳过并登记。** Q5 记录残留，验证现行代码已接管开关语义。若有旧读者或回滚兼容需要，先报 Roye 确认，保留现有配置与偏好。

### 0079_drop_shares.sql

- [SQL](../migrations/0079_drop_shares.sql#L16) 删除四个分享专用写入守卫，重建 `p5_membership_token_namespace`，保留对 `subscription_tokens`、`legacy_subscription_routes`、`unified_subscription_mappings` 三个现行命名空间的检查，移除对两张分享表的检查。随后删除 `user_subscription_shares` 和 `shares`，清理 Q6 所列的五个设置键及 `user_permission_overrides`、`permission_defaults` 的 `share.create` 行。
- 现行前后端已移除分享功能（提交 `28c32dd`），但 [会员邀请或换令牌仍写入 p5_membership_tokens](../worker/plans/memberships.ts#L162)。旧表和旧触发器同时存在时，旧分享记录仍可能参与命名空间检查。旧表已缺但 [旧触发器](../migrations/0043_backfill_legacy_template_metadata.sql#L225) 仍引用它时，相关写入可因缺表失败。触发器本身缺失也意味着现行检查缺失。
- `DROP` 使用 `IF EXISTS`，重建触发器前先删同名对象；前置表和列齐全时，重复执行通常收敛到相同结构，仍会替换可能已演进的规则，并删除后来写入的匹配数据。文件注释记载 2026-12-27 删前两表均为 0 行且已备份，需独立复核。0081–0083 未接管这项触发器职责。
- **建议仅登记。** Q6 确认旧对象、旧键和旧权限行的清理结果，以及现行触发器完整。发现残留或触发器漂移时暂停登记，提交 Roye 单独决策，禁止重跑原删除脚本。

### 0080_drop_user_settings_snapshots.sql

- [SQL](../migrations/0080_drop_user_settings_snapshots.sql#L1) 删除 `user_settings_snapshots_revision` 及 `user_settings_snapshots`。旧表列为 `id`、`revision`、`source`、`document_json`、`created_at`、`created_by`，索引为 `(revision,id)`，见 [0060](../migrations/0060_user_settings_snapshots.sql#L15)。迁移无回填。
- 当前 [用户设置仍读取 system_settings](../worker/system/user-settings.ts#L41)，[版本键仍用于乐观锁](../shared/user-settings-registry.ts#L4)。历史快照和回滚入口已随 `0245e87` 移除。旧表缺失对当前设置读写无影响，存在时只是退役存储，非空时仍有历史价值。
- 两条删除语句有 `IF EXISTS`，对象缺失时重放为空操作，存在时删除全部历史快照。文件注释记载生产曾为 0 行，需复核。0081–0083 无依赖。
- **建议跳过并登记。** Q7 确认对象和行数。旧表若仍在，保留原样。非空时先报 Roye 核实留存要求，再决定登记。

## 协调员只读查询

按 Q0 到 Q8 核查。在表和字段存在后才执行引用它们的计数，缺项记录为“对象缺失”或“未核验”，不能填成 0。先查结构再查行数，较大汇总安排在低负载时段。报告保留对象定义、数量和差异，避免附带 URL、私人配置、用户标识或令牌内容。待回填的结果包括查询时间、目标库标识、对象差异、计数、历史证据出处和建议处置。

### Q0 · 账本和确切文件名

```sql
SELECT type, name, sql FROM sqlite_schema WHERE name = 'd1_migrations';

-- 仅在账本及下列字段存在时执行。
WITH expected(name) AS (VALUES
  ('0074_client_apps.sql'), ('0075_consolidate_downloads.sql'),
  ('0076_catalog_node_labels.sql'), ('0077_plan_nodes.sql'),
  ('0078_drop_node_groups.sql'), ('0079_default_features_always_on.sql'),
  ('0079_drop_shares.sql'), ('0080_drop_user_settings_snapshots.sql'),
  ('0081_provider_accounts.sql'), ('0082_provider_pools.sql'),
  ('0083_provider_delivery.sql')
)
SELECT e.name, COUNT(d.name) AS ledger_rows,
       MIN(d.applied_at) AS first_applied_at, MAX(d.applied_at) AS last_applied_at
FROM expected e LEFT JOIN d1_migrations d ON d.name = e.name
GROUP BY e.name ORDER BY e.name;

-- 排查重命名或只用数字前缀登记的历史条目。
SELECT name, applied_at FROM d1_migrations
WHERE substr(name, 1, 4) BETWEEN '0074' AND '0083' ORDER BY name, id;
```

### Q1 · 0074、0075 下载目录

```sql
SELECT type, name, tbl_name, sql FROM sqlite_schema
WHERE name IN ('client_apps','client_apps_order','client_apps_enabled',
               'apps','app_platforms','system_settings') ORDER BY type, name;

SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('client_apps')
ORDER BY cid;
SELECT COUNT(*) AS legacy_client_apps FROM client_apps;
SELECT COUNT(*) AS apps FROM apps;
SELECT COUNT(*) AS app_platforms FROM app_platforms;
SELECT COUNT(*) AS orphan_platforms FROM app_platforms p
WHERE NOT EXISTS (SELECT 1 FROM apps a WHERE a.id = p.app_id);
SELECT key, value FROM system_settings WHERE key = 'apps_d1_ready';
```

若读路径仍是 KV，应在获准的只读核对中确认运营目录内容。D1 有表或有行，不能单独证明当前走 D1 或已保留全部旧链接。

### Q2 · 0076 的七列与覆盖

```sql
SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name IN ('nodes','sources');
SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('nodes')
WHERE name IN ('region_label','region_label_manual','original_name') ORDER BY cid;
SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('sources')
WHERE name IN ('inbound_filter','inbound_rename','last_filtered_count','last_filtered_names')
ORDER BY cid;

SELECT COUNT(*) AS nodes, COUNT(region_label) AS labeled,
       COUNT(CASE WHEN region_label_manual = 1 THEN 1 END) AS manually_labeled,
       COUNT(original_name) AS with_original_name FROM nodes;
SELECT COUNT(*) AS sources, COUNT(inbound_filter) AS configured_filters,
       COUNT(inbound_rename) AS configured_renames,
       COUNT(last_filtered_count) AS with_filter_count,
       COUNT(last_filtered_names) AS with_filter_names FROM sources;
```

### Q3 · 0077 结构和成员覆盖

```sql
SELECT type, name, tbl_name, sql FROM sqlite_schema
WHERE tbl_name IN ('plan_definitions','plan_node_members','plan_source_rules')
ORDER BY tbl_name, type, name;
SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('plan_definitions')
WHERE name = 'outbound_rename';

SELECT COUNT(*) AS plans, COUNT(outbound_rename) AS renamed_plans FROM plan_definitions;
SELECT relation, origin, COUNT(*) AS rows FROM plan_node_members
GROUP BY relation, origin ORDER BY relation, origin;
SELECT auto_include, COUNT(*) AS rows FROM plan_source_rules
GROUP BY auto_include ORDER BY auto_include;
SELECT COUNT(*) AS plans_without_included_members FROM plan_definitions p
WHERE NOT EXISTS (
  SELECT 1 FROM plan_node_members m WHERE m.plan_id = p.id AND m.relation = 'included'
);
SELECT COUNT(*) AS orphan_members FROM plan_node_members m
WHERE NOT EXISTS (SELECT 1 FROM plan_definitions p WHERE p.id = m.plan_id)
   OR NOT EXISTS (SELECT 1 FROM nodes n WHERE n.id = m.node_id);
SELECT COUNT(*) AS orphan_rules FROM plan_source_rules r
WHERE NOT EXISTS (SELECT 1 FROM plan_definitions p WHERE p.id = r.plan_id)
   OR NOT EXISTS (SELECT 1 FROM sources s WHERE s.id = r.source_id);
```

无成员的套餐可以是有意为空、使用直接节点或使用其他交付方式。根据旧套餐覆盖证据逐项判断。

### Q4 · 0078 转换和删组后的验证

```sql
SELECT type, name, tbl_name, sql FROM sqlite_schema
WHERE name IN (
  'groups','group_sources','group_nodes','group_node_order','plan_node_groups',
  'delivery_group_order','subscription_groups','plan_groups','subscription_nodes',
  'plan_node_members','p5_plan_snapshots','compile_jobs','compile_job_created',
  'p5_plan_snapshots_no_update','entitlement_group_in_use','redemption_group_in_use',
  'entitlement_version_groups_exist'
) OR (type IN ('trigger','view') AND sql IS NOT NULL AND (
  lower(sql) LIKE '%group_nodes%' OR lower(sql) LIKE '%group_sources%'
  OR lower(sql) LIKE '% groups%' OR lower(sql) LIKE '%plan_node_groups%'
  OR lower(sql) LIKE '%delivery_group_order%' OR lower(sql) LIKE '%new.group_id%'
)) ORDER BY type, name;

SELECT name, type, "notnull", dflt_value FROM pragma_table_info('compile_jobs')
WHERE name IN ('group_id','operation_json','plan_id') ORDER BY cid;
SELECT COUNT(*) AS retained_counter FROM system_settings WHERE key = 'next_group_id';
SELECT COUNT(*) AS subscription_node_rows,
       COUNT(DISTINCT subscription_id) AS subscriptions_with_nodes FROM subscription_nodes;
SELECT COUNT(*) AS tied_positions FROM (
  SELECT subscription_id, position FROM subscription_nodes
  GROUP BY subscription_id, position HAVING COUNT(*) > 1
);
SELECT COUNT(*) AS snapshots,
       COUNT(CASE WHEN NOT json_valid(config_json) THEN 1 END) AS invalid_json,
       COUNT(CASE WHEN json_valid(config_json)
         THEN CASE WHEN json_type(config_json, '$.groupIds') IS NOT NULL THEN 1 END
       END) AS still_has_group_key,
       COUNT(CASE WHEN json_valid(config_json)
         THEN CASE WHEN json_type(config_json, '$.nodeIds') = 'array' THEN 1 END
       END) AS has_node_array FROM p5_plan_snapshots;

-- 对还存在的旧表分别执行。
SELECT COUNT(*) AS rows FROM groups;
SELECT COUNT(*) AS rows FROM group_sources;
SELECT COUNT(*) AS rows FROM group_nodes;
SELECT COUNT(*) AS rows FROM group_node_order;
SELECT COUNT(*) AS rows FROM plan_node_groups;
SELECT COUNT(*) AS rows FROM delivery_group_order;
SELECT COUNT(*) AS rows FROM subscription_groups;
SELECT COUNT(*) AS rows FROM plan_groups;
```

在旧组核心表仍齐全且快照 JSON 检查通过时，或在迁移前备份副本上，可检查动态规则候选。以旧版解析器语义核实候选及规则字段是否为空。

```sql
WITH referenced(group_id) AS (
  SELECT group_id FROM plan_node_groups
  UNION SELECT group_id FROM delivery_group_order
  UNION SELECT j.value FROM p5_plan_snapshots s, json_each(s.config_json, '$.groupIds') j
  WHERE json_type(s.config_json, '$.groupIds') = 'array'
)
SELECT COUNT(*) AS referenced_groups_with_rules
FROM groups g JOIN referenced r ON r.group_id = g.id
WHERE g.match_rules IS NOT NULL AND trim(g.match_rules) NOT IN ('','{}','null');
```

若同一库仍具备静态转换所需表和列，用下列查询定位尚未固化的交付配对。旧组已删除时，从备份只读导出相同逻辑的期望配对和快照节点集合，在隔离环境与目标只读结果对比。

```sql
WITH expected(subscription_id, node_id) AS (
  SELECT DISTINCT d.subscription_id, n.id
  FROM delivery_group_order d
  JOIN groups g ON g.id = d.group_id AND g.enabled = 1
  CROSS JOIN nodes n
  WHERE n.enabled = 1
    AND NOT EXISTS (
      SELECT 1 FROM group_nodes x
      WHERE x.group_id = g.id AND x.node_id = n.id AND x.relation = 'excluded'
    )
    AND (
      EXISTS (SELECT 1 FROM group_nodes i
        WHERE i.group_id = g.id AND i.node_id = n.id AND i.relation = 'included')
      OR EXISTS (SELECT 1 FROM group_sources gs
        JOIN sources s ON s.id = gs.source_id AND s.enabled = 1
        WHERE gs.group_id = g.id
          AND EXISTS (SELECT 1 FROM json_each(n.source_ids) j WHERE j.value = gs.source_id))
    )
)
SELECT COUNT(*) AS missing_static_delivery_pairs FROM expected e
WHERE NOT EXISTS (SELECT 1 FROM subscription_nodes sn
  WHERE sn.subscription_id = e.subscription_id AND sn.node_id = e.node_id);
```

以切换时点为准，比较旧交付节点与新增配对、顺序和数量，比较每份旧快照原有直接节点加应纳入组成员的并集，并比较每个套餐旧组可见集合与现行成员。对合法的后续增删用历史记录解释差异。动态规则用对应历史解析结果校核，静态查询只适用于 0078 明确实现的范围。旧表消失或快照没有 `groupIds` 只证明现状，不能单独证明转换完整。

### Q5 · 0079 默认功能的数据残留

```sql
SELECT name, sql FROM sqlite_schema WHERE type = 'table'
AND name IN ('notification_channels','notification_policies','notification_preferences','system_settings');

SELECT COUNT(*) AS inapp_channel_rows,
       COUNT(CASE WHEN enabled = 0 THEN 1 END) AS disabled_inapp_rows
FROM notification_channels WHERE id = 'inapp';
SELECT priority, mode, COUNT(*) AS rows
FROM notification_policies WHERE channel_id = 'inapp' GROUP BY priority, mode;
SELECT mode, COUNT(*) AS rows FROM notification_preferences
WHERE channel_id = 'inapp' GROUP BY mode;

SELECT key, COUNT(*) AS old_false_rows FROM system_settings
WHERE key IN (
  'user_settings.subscriptions.page_enabled', 'user_settings.subscriptions.show_aggregate',
  'user_settings.subscriptions.show_per_plan', 'user_settings.nodes.page_enabled',
  'user_settings.nodes.allow_view_switch', 'user_settings.mine.show_subscription_summary',
  'user_settings.mine.show_redeem_entry', 'user_settings.mine.show_app_download_entry',
  'user_settings.mine.show_notification_prefs_entry', 'user_settings.redeem_allowed',
  'show_app_downloads'
) AND value = 'false' GROUP BY key ORDER BY key;
```

### Q6 · 0079 分享退役和会员令牌触发器

```sql
SELECT type, name, tbl_name, sql FROM sqlite_schema
WHERE name IN (
  'shares','user_subscription_shares','p5_membership_tokens','subscription_tokens',
  'legacy_subscription_routes','unified_subscription_mappings','p5_membership_token_namespace',
  'p5_member_guard_shares_insert','p5_member_guard_shares_update',
  'p5_member_guard_user_subscription_shares_insert','p5_member_guard_user_subscription_shares_update',
  'system_settings','user_permission_overrides','permission_defaults'
) OR (type IN ('trigger','view') AND (
  lower(sql) LIKE '%user_subscription_shares%' OR lower(sql) LIKE '% shares %'
)) ORDER BY type, name;

SELECT COUNT(*) AS shares_rows FROM shares;
SELECT COUNT(*) AS user_subscription_shares_rows FROM user_subscription_shares;
SELECT key, COUNT(*) AS rows FROM system_settings
WHERE key IN ('share_settings','shares_d1_ready','next_share_id','shares_schema_version','shares_updated_at')
GROUP BY key ORDER BY key;
SELECT COUNT(*) AS share_overrides FROM user_permission_overrides WHERE permission_key = 'share.create';
SELECT COUNT(*) AS share_defaults FROM permission_defaults WHERE permission_key = 'share.create';
```

核对保留的三项检查以及 `BEFORE INSERT` 和 `P5_TOKEN_CONFLICT` 行为，以触发器 SQL 审阅完成生产只读核对。禁用生产写入探针。

### Q7 · 0080 设置快照

```sql
SELECT type, name, tbl_name, sql FROM sqlite_schema
WHERE name IN ('user_settings_snapshots','user_settings_snapshots_revision','system_settings')
ORDER BY type, name;
SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('user_settings_snapshots')
ORDER BY cid;
SELECT COUNT(*) AS settings_snapshots FROM user_settings_snapshots;
SELECT COUNT(*) AS live_revision_rows FROM system_settings WHERE key = 'user_settings_revision';
```

### Q8 · 0081–0083 依赖核对

```sql
SELECT type, name, tbl_name, sql FROM sqlite_schema
WHERE tbl_name IN (
  'provider_accounts','provider_templates','provider_pools','provider_slots',
  'provider_jobs','provider_node_cache','provider_usage_snapshots'
) ORDER BY tbl_name, type, name;
SELECT name, type, "notnull", dflt_value FROM pragma_table_info('provider_accounts')
WHERE name = 'auto_provision_enabled';
```

[0081](../migrations/0081_provider_accounts.sql) 建供应商账户。[0082](../migrations/0082_provider_pools.sql) 扩展账户并建模板、池、席位和任务，模板引用既有 `plan_definitions.id`，席位引用既有 `user_plans.id`。[0083](../migrations/0083_provider_delivery.sql) 依赖 0082 的席位和池建节点缓存及用量快照。顺序为 0081 → 0082 → 0083。三文件均有无存在性保护的 DDL。其对象在场只能证明供应商结构状态，不能为 0074–0080 的任何登记背书。本方案不处置这三条。

## 报批、执行顺序与回滚

1. **先完成只读验收。** 协调员把 Q0–Q8 的实测和证据填回方案。提交 Roye 的记录至少含完整文件名、实际账本条数、处置理由、结构或数据差异、备份证据和阻塞项。登记成功与否按文件名独立验收，同号 0079 分开处理。已有单条有效记录无需再补，重复记录、结构漂移或证据不足均留待复核。
2. **授权后建立每步恢复点。** 在隔离副本验证查询和拟议的单条变更，校验备份可恢复。计划执行窗口内为每步保留带 UTC 时间的 D1 恢复点、校验值、目标实例、账本清单、相关对象定义和基线计数。对 0078 另需转换前的历史备份或当时验收材料，当前恢复点不能替代该历史证据。执行过程中若无法界定同期写入影响，暂停。
3. **按文件逐条处理。** 建议顺序为 0074 → 0075 → 0076 → 0077 → 0078 → 0079 默认功能 → 0079 分享 → 0080。每条先复查待处理条件，完成后重跑对应 SELECT 核对结构、计数及账本唯一条目，再进入下一条。0074/0075/0079 默认功能/0080 的跳过理由留在审批记录。0076 和 0077 若缺结构，分别先做经审批的缺项增量、复核，再登记对应文件。0077 的结构增量及数据保全证据是评估 0078 的门槛。若候选增量触及红线或无法证明兼容，停在对应条目。禁止整批运行和执行带删除或数据更新的原历史文件。
4. **发现偏差即停。** 仅登记或跳过并登记时，回滚范围为这次新增的那一条账本记录，保留原有记录。经 Roye 批准后按执行记录核准撤销，并防止回到待迁移状态后被后续批处理自动执行。增量失败或发现遗漏时，先用只读检查确定哪些步骤已落地，避免再次执行已成功的语句。优先沿已验证的加法路径修复。若必须恢复，从对应步骤前的恢复点先恢复到隔离实例并对账，评估恢复后缺失的同期写入，再由 Roye 决定。严禁用反向删列、删表或手工猜测数据恢复生产。历史组、分享或快照数据若已删除，只能从当时备份或可验证历史证据查回。

## 生产只读验证结果（协调员 2026-12-29 回填）

56 条只读查询已在生产 D1 执行（原始结果存 hwsg /root/audit-results.json）。报错均为退役表不存在（client_apps、groups 等八张组表、shares、user_settings_snapshots），与预期一致；Q5、Q6 的 WITH 查询因引用已删的 groups/delivery_group_order 报错，该两项以其余查询结果替代判断。

- Q0 账本：0074–0083 共 11 个文件名登记行数全为 0，账本止于 0073；无别名或重复记录。
- Q1 下载：client_apps 表不存在，现行 apps 1 行、app_platforms 1 行、孤立平台 0、apps_d1_ready=true。0074/0075 跳过并登记成立。
- Q2 标签：nodes 三列与 sources 四列齐全，65 个节点全部有地区标签，2 个来源均有筛选计数。0076 仅登记成立。
- Q3 套餐：outbound_rename 列存在，成员表 included/backfill 57 行，来源规则 auto_include 2 行，无成员套餐 0、孤儿 0。0077 仅登记成立。
- Q4 旧组：八张组表全部不存在，编译与快照残留计数为 0。0078 仅登记成立。
- Q5 默认功能：站内渠道 1 行且未禁用，required 策略 8 行，旧偏好与旧键查询无残留行。0079 默认功能跳过并登记成立。
- Q6 分享：shares 与 user_subscription_shares 表不存在，分享覆盖与默认计数为 0。0079 分享退役仅登记成立。
- Q7 快照：user_settings_snapshots 表不存在，现行设置版本键 0 行。0080 跳过并登记成立。
- Q8 供应商：provider 相关表与索引齐全，auto_provision_enabled 列存在默认 0。0081–0083 结构已在生产、仅登记成立。

结论：11 个文件全部只需补登记，不需要增量应用任何结构；登记本身是写账本操作，须 Roye 批准后按完整文件名逐条执行并复核，禁止 wrangler migrations apply 整批重放。
