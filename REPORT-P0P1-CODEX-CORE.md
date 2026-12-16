# SubPanel P0/P1 核心线交付

分支 `task/p0p1-codex-core` 基于核验后的 GitHub main `79e75a8`。本线在独立 worktree 中完成验证。生产事实来自协调员提供的只读预检和 schema 快照。本线未连接生产、合并 main、部署或安装 hwsg 调度。

| 项目 | 状态 | 交付与验收 |
| --- | --- | --- |
| P0-1 Cron | 代码完成，生产待腾配额 | `*/15 * * * *`，一轮只选一个到期源。12 项任务在 D1 落盘开始、结束、状态、错误码、上次完成及连败次数；`cron_runs` 留滚动 30 天源调度记录。 |
| 迁移漂移 | 代码及隔离验证完成，生产列核验前禁止回填 | 空库 151 张业务表，生产清单 131 张含两个系统表。仓库独有 22，补建 20、明确退役 2。SQLite 两种库形态各连跑两遍，ledger SQL 连跑两遍仍 72 行。 |
| 0069 | 按已知零行可安全执行 | claim 拒绝非加密载荷。执行前重新验证行数、执行后检查未消费非密文及升级窗口。 |
| 定时备份 | 脚本和隔离演练完成，hwsg/R2 待协调员配置 | UTC 时间戳，14 份日备、8 份周备、SHA-256、R2 可配置、重试退避，完整恢复 153 表。 |
| 出口代理 | 代码与行为测试完成 | 源抓取的直连/代理共享 HTTPS、origin 白名单和逐跳校验。两路都有既有 DoH 校验及有界传输。 |
| Readiness | 代码与行为验证完成，生产通知目标待确认 | 保留轻量 liveness，新增匿名聚合 readiness 和任务级管理员状态。告警通过启用的 Telegram Bot 发给一个已绑定的启用管理员。 |

## 迁移逐表与列漂移

SQLite 执行所有截至 0070 的历史迁移得到 151 张应用表。Wrangler 隔离 D1 运行完整分支得到 154 张表（153 张应用表和 `d1_migrations`），72 条迁移记录。生产侧多出 `_cf_KV` 和 `d1_migrations`，均由平台管理。生产 129 张应用表全部和历史链有同名表，生产只有平台表属于仓库应用 schema 以外。

| 缺表 | 处置及证据 |
| --- | --- |
| `subscription_templates` | 补建。 `worker/templates/repository.ts` 读取模板及发布版本。 |
| `subscription_template_versions` | 补建。同一 repository 渲染连接，含原始索引及版本转换触发器。 |
| `subscription_template_default` | 补建。同一 repository 读取；恢复 ID 1 的 NULL 默认行，保留既有配置。 |
| `subscription_template_bindings` | 补建。模板读取和 `worker/delivery/repository.ts` 清理继续使用。 |
| `conversion_bindings` | 补建。模板 repository 读取 sing-box 显式绑定。 |
| `conversion_profile_versions` | 补建。模板 repository 读取 sing-box 编译结果。 |
| `conversion_profiles` | 补建。转换绑定和版本的外键目标，且由模板插入触发器维护。 |
| `conversion_rule_version_snapshots` | 不补建。历史收缩清单列为退役，应用源码无引用，最终 schema 无入向外键或触发器依赖。 |
| `user_subscription_access` | 不补建。0043 说明聚合 token 已迁入新结构，并改写 token 防冲突触发器。应用源码无引用，最终 schema 无入向外键。 |
| `subscriptions` | 补建。应用只找到路由/字符串等同名项，仍是本次保留的历史兑换表外键目标，保留空兼容表。 |
| `subscription_groups` | 补建。应用无字面引用，保守维持历史 FK 及分组排序约束。 |
| `plans` | 补建。应用同名引用多为套餐模块，历史订阅和约束映射仍有 FK。 |
| `plan_groups` | 补建。应用无字面引用，保守保留历史套餐分组约束。 |
| `entitlement_templates` | 补建。应用无字面引用，历史权限、私有模板及兑换记录外键共用。 |
| `entitlement_template_versions` | 补建。应用无字面引用，历史批次外键及版本不可变触发器依赖。 |
| `entitlement_plan_policies` | 补建。应用无字面引用，保守保留历史计划映射约束。 |
| `private_entitlement_templates` | 补建。应用无字面引用，保守保留历史发行、归档和所有权防护。 |
| `user_template_bindings` | 补建。应用无字面引用，历史绑定兑换复合外键和归档条件依赖。 |
| `redemption_batches` | 补建。应用无字面引用，历史兑换码外键依赖。 |
| `redemption_codes` | 补建。应用无字面引用，历史两种兑换流水外键依赖。 |
| `redemption_records` | 补建。应用无字面引用，保留历史兑换视图及约束兼容。 |
| `binding_redemption_records` | 补建。应用无字面引用，保留历史兑换视图及复合键兼容。 |

应用引用搜索覆盖 `src/`、`worker/`、`shared/`，对 `plans` 和 `subscriptions` 另外搜索 SQL 表操作上下文。历史兼容表的空壳只恢复最终 DDL，已丢失的历史数据须从另有依据的备份恢复。0071 的 CREATE TABLE/INDEX/TRIGGER 可重复执行。隔离验证同时核对对象集、默认行、外键及完整性。

备份列快照与仓库同名表的原始比对如下。`_cf_KV` 和 `d1_migrations` 未出现在 129 表列快照，未参加此列差。快照含 `CREATE` 假列，并在生产已成功查询 `sources.egress` 时仍将其列为缺失。多个疑似遗漏项来自 ALTER TABLE，以下结果不能替代生产真实列验证。

```text
audit_logs: repo only action, actor_user_id, created_at, detail, target_id; backup only —
compile_job_items: repo only copy_id, error_code, outcome, reviewed_state; backup only CREATE, actor, changes_json, created_at, request_hash, request_id, revision, user_id
compile_jobs: repo only operation_json; backup only —
domain_verification_challenges: repo only method; backup only —
domains: repo only access_scope, last_check_result, retired_at, verification_method; backup only —
groups: repo only enabled, match_rules, remark; backup only —
mail_broadcasts: repo only body, created_at, created_by, failed, sent_at, subject, target, total; backup only —
mail_templates: repo only body, subject, updated_at; backup only —
mcp_approvals: repo only snapshot_json; backup only —
nodes: repo only source_metadata; backup only —
p5_plan_snapshots: repo only sharing_allowed, template_version_id; backup only —
p5_redeem_batches: repo only activation_window_seconds, traffic_bytes; backup only —
redeem_codes: repo only p5_batch_id, p5_snapshot_id; backup only —
redemptions: repo only request_fingerprint; backup only —
revoked_sessions: repo only expires_at, revoked_at, user_id; backup only —
site_settings: repo only accent_color, contact_email, default_locale, favicon_asset_id, footer_text, logo_asset_id, logo_dark_asset_id, maintenance_enabled, maintenance_message, support_url; backup only —
sources: repo only egress, keep_on_failure, sync_metadata; backup only —
subscription_platform_settings: repo only renderer; backup only —
user_plans: repo only p5_snapshot_id; backup only —
users: repo only admin_note, deleted_at, display_name, last_login_at, profile_version; backup only —
```

用以下命令重跑 SQLite 对照。

```sh
python3 development/scripts/verify-d1-schema-repair.py /path/to/prod-tables.txt /path/to/prod-schema-from-backup.json
```

## 0069 判定与 0070 顺序

预检 `mcp_sensitive_deliveries` 总行数为 0。claim 在 `worker/plans/admin-runtime.ts` 解析 JSON 后要求 `encrypted` 封套，校验结构、通过 AES-GCM 解密后才以条件 UPDATE 消费，消费时覆写为 JSON `null`。0069 清除未消费、非 `null`、没有加密字段的载荷，依赖 0052 的表。0070 为 revocation 和邮件验证保留期增加列和索引，两者无直接依赖，实际执行按 0069 → 0070 顺序。生产行仍为零且旧写入被冻结时，0069 不会修改任何行。执行前如出现行，重新以聚合验证，尤其在发现非密文或有效领取期间，重新确定处理窗口。

冻结旧版写入时记录 UTC 毫秒值 `window_start_ms`，新版本通过 smoke 后记录 `window_end_ms`。以下 `:window_start_ms` 和 `:window_end_ms` 由协调员替换为整数，前后只取计数。

```sql
SELECT count(*) AS total,
 count(*) FILTER (WHERE consumed_at IS NULL AND payload <> 'null'
   AND coalesce(json_type(payload,'$.encrypted'),'missing') <> 'object') AS pending_non_encrypted,
 count(*) FILTER (WHERE consumed_at IS NOT NULL AND payload <> 'null') AS consumed_nonempty
FROM mcp_sensitive_deliveries;

SELECT count(*) AS window_non_encrypted
FROM mcp_sensitive_deliveries
WHERE created_at >= :window_start_ms AND created_at <= :window_end_ms
  AND consumed_at IS NULL AND payload <> 'null'
  AND coalesce(json_type(payload,'$.encrypted'),'missing') <> 'object';
```

0069 执行后三个异常计数均应为 0。窗口查询与全表查询都应为零异常。

## Cron、代理及 readiness 行为

- 每个 tick 选一个源。生产两源均为 60 分钟间隔，15 分钟 tick 提供每小时四个选择机会，可覆盖现有两个同时到期的源；每小时一次只能处理一个。远程失败仍使用原有下降策略，最多连续 8 次失败后停止自动尝试。仓库经搜索无 redeploy 脚本，hwsg 的脚本按协调员预检只动态注入 routes；接入时确认触发器仍在最终配置。仓库配置保持无静态 routes。
- `/api/admin/operations/status` 保留既有 `cron`，增加 `tasks`，为每个任务记录最近一轮及最近成功时间，超过 30 分钟无调度标记 `missed`，无观察值为 `unknown`。任务结果为 runner 结果，已有邮件与批量任务逐条结果仍由各自队列/任务表记录；统一通知 runner 的失败/重试也计入任务失败。空闲且成功完成选源记为正常 cron tick。
- 目录出口设置走管理员路由、目录 scope 与 `catalog.sources.egress` action 权限并审计。设置限远程来源，所选节点需启用且为支持的代理协议；用户实际访问节点模式需请求 IP 对应唯一启用的代理节点。来源读回时继续兼容旧配置。代理和生产直连对目标与每个跳转使用同一 HTTPS 与 `REMOTE_FETCH_ORIGINS` origin 白名单，拒绝内嵌凭证、保留地址及未批准跳转。既有 15 秒全请求、12 秒单跳与 5 MiB 响应上限继续有效，最多跟随 3 次跳转。两路验证 DoH 结果，代理固定已验证目标 IP。直连的 `cf.resolveOverride` 对非本站 zone 的第三方地址有运行时限制，仍依赖 Cloudflare fetch 的联网边界，保留原有限制。当前 HTTPS 目标可用 HTTP CONNECT 或 SOCKS5 出口。Worker 套接字现有实现对需要嵌套 TLS 的 HTTPS 代理组合安全拒绝，启用出口前应使用受支持的传输。生产两源都无代理配置。
- `/api/health` 返回 HTTP 200 和原有 `{ "ok": true }`。 `/api/readiness` 对健康返回 200，未知或依赖不健康时返回 `degraded`/503，读取失败时返回 `down`/503。响应只含状态、时间戳、年龄、计数和邮件配置布尔值，读取失败时配置为未知。Cron 未成功超过两个周期为 stale。源聚合字段固定为 `enabledSourceCount`、`overdueSourceCount`、`staleSourceCount`、`oldestSuccessAgeSeconds`。无可信 D1 目录数据时降级 unknown，未成功的源按创建时间算超期。队列按待处理 in-scope refresh items 计数。生产邮件当前未配置，因此 readiness 可保持 degraded，具体分项仍可验收。
- Cron 或源过期时发送告警，源阈值为两倍刷新间隔。队列至少 20 个待处理项且连续观察达 30 分钟触发告警。D1 保存异常与恢复转换、发送租约和退避状态；同一异常只通知一次，恢复提示也只发一次。失败按 15、30 分钟退避，单轮异常或恢复最多 3 次尝试，成功恢复后同信号再次告警冷却一小时。沿用启用的通知中心 Telegram Bot 和已绑定的第一个启用管理员（按 ID 排序）。无绑定或 Bot 密钥不可用时没有发送目标。整条调度失效时，由外部 readiness 探针观察 503，内部通知在调度恢复后可补报；Worker 停跑期间自身无法主动发报。

## 备份演练

本地所有迁移加种子数据生成等价 SQL，使用生产备份脚本的 `--input-sql` 路径生成时间戳文件和周备，再从每日文件恢复到全新 SQLite。恢复并验收耗时 **0.048 秒**，153 张应用表，users、sources、nodes、plan_definitions、user_plans、audit_logs 各 1 行，与源一致。SQLite integrity 和外键检查通过。SHA-256 为 `4c02625f7883fb8ac75493f3e67610352d0abad357e3b4b91cdd165995cd388d`。这是小型隔离样本耗时，生产 RTO 尚未测量。安装、卸载、异地 R2 配置、密钥和 redeploy 改名在 [D1 备份手册](development/scripts/D1-BACKUP.md)。本线没有使用生产导出数据或 R2 凭证。隔离 Wrangler D1 的实际 SQL 导出也经过备份脚本和重排后恢复，SQLite 用时 0.386 秒，154 张表及 375 个具名 schema 对象与源一致。验证了视图先于相应触发器恢复，重排文件也成功导入另一套隔离 Wrangler D1。模拟轮转只删除匹配的旧文件，保留 14 个日备与 8 个周备及各自校验文件。模拟 AWS CLI 失败验证 3 次尝试、10/20 秒退避和本地备份保留。

## 总协调员接入顺序与回滚点

1. **先锁定变更窗口与配额。** OnWarp 已用 5/5 个 cron，协调员取得空位后再带 trigger 部署，勿由脚本替其他 Worker 停跑。核对分支集成后 0071–0073 编号仍唯一；若加入其他迁移，额外迁移需另行核验和登记。
2. **保留恢复点。** 冻结旧写入并记录窗口开始毫秒值。先生成 UTC 时间戳 D1 快照、SHA-256、各关键表 COUNT 以及当前平台 ledger 和触发器清单。保存 D1 Time Travel 恢复点、KV/资产和现有部署快照。使用独立 SQLite 验证 D1 导出的表、行与外键。查询 `SELECT count(*) FROM d1_migrations;`，预期 0。备份或清单与预检变化时，先查明差异。
3. **核实基线并补建。** 在生产只读查询真实列、索引、触发器。使用 `PRAGMA table_info(<table>)`（覆盖上方 20 个列差表），以及 `SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type IN ('table','index','trigger','view') ORDER BY type,name;`，与本地迁移后的 DDL 对照。存在额外真实差异时先生成、审核并演练对应修复 SQL，不能用账本掩盖差异。历史 SQL 在空账本上不能直接全部重放。对 0069 先查计数再单独执行已审查 SQL。随后 `PRAGMA table_info(revoked_sessions);` 和 `PRAGMA index_list(revoked_sessions);`、`PRAGMA index_list(email_verifications);` 验证 0070。仅在 `expires_at` 缺失且确认 0068 基线后执行完整 0070，已有列时只核实或补齐缺失的 IF NOT EXISTS 索引和回填效果，确认 `SELECT count(*) FROM revoked_sessions WHERE expires_at IS NULL;` 为 0。按顺序显式执行 0071、0072、0073 的 SQL 文件（可用 D1 execute 的 file 模式，保持 migrations apply 未执行）。
4. **在写账本前验收。** 以 0071 的 CREATE 清单核对 20 个补建表及对象、以 0072–0073 清单核查状态表。若预检后无其他变化，生产总表数由 131 到 153（含平台两表）。查 `SELECT id,template_id FROM subscription_template_default;` 预期 `1,NULL`，查补建各表行数预期 0（上述 singleton 除外）。比对既有关键表 COUNT 和分项外键，执行 `PRAGMA foreign_key_check;` 预期无行。初次部署前跑 0069 聚合；部署后记录窗口结束时间复查。账本应仍为 0。一般回滚优先恢复步骤 2 快照，0069 如有数据变更不可通过逆向 UPDATE 恢复。
5. **回填账本。** 仅当前置验证全部通过，运行 `python3 development/scripts/d1-migration-ledger.py --verified-through 0073 > ledger-reviewed.sql`。核对预期 72 个文件名，应用审核后的 SQL。 `SELECT count(*) AS rows,count(DISTINCT name) AS unique_names FROM d1_migrations WHERE applied_at='2026-12-16T00:00:00Z';` 预期 72/72。核对 `wrangler d1 migrations list subpanel-d1 --remote` 无待应用。账本回滚只删除本次登记标记且属于审核清单的行，保留其余记录；需要撤回 schema 时先恢复旧 Worker，冻结写入并验证新增表无业务数据，再按下述清单操作或恢复快照。
6. **部署验收。** 核对最终 Wrangler 配置动态 routes 及 `*/15 * * * *`，部署后查 Cloudflare schedules 清单确认实际生效。等待首轮及下一轮，对照 `SELECT status,ran_at,finished_at,error_code FROM cron_runs ORDER BY ran_at DESC LIMIT 8;` 与 `SELECT task,status,started_at,finished_at,last_success_at,consecutive_failures FROM cron_task_status ORDER BY task;`。核对健康接口、管理员鉴权、源计数和队列计数。确认 Telegram 的启用管理员绑定存在，再在隔离环境演练异常与恢复。配置独立 readiness 探测监控停调度。部署回滚恢复原 Worker 版本和其触发器配置，保留快照及任何已新增数据待核查。
7. **安装备份。** 按手册用 hwsg dev-config 配置专用 R2 目标，先手工跑一次导出、上送并下载校验，再装 crontab。修改 `/root/redeploy_subpanel.py` 使用唯一的 UTC 时间戳导出文件名，同时保留动态 routes 和 triggers。

只回滚 0071–0073 时，验证全部补建表仍为空（允许 ID 1、NULL 的默认行），且确认生产窗口中没有新写入引用，再按依赖顺序 DROP。表上的本次索引和触发器随表删除。

```text
readiness_alert_state, cron_task_status,
binding_redemption_records, redemption_records, redemption_codes, redemption_batches,
entitlement_plan_policies, user_template_bindings, private_entitlement_templates,
entitlement_template_versions, entitlement_templates, subscription_groups, subscriptions,
plan_groups, plans, conversion_bindings, conversion_profile_versions, conversion_profiles,
subscription_template_bindings, subscription_template_default, subscription_template_versions,
subscription_templates
```

恢复到补建前会恢复原生产漂移，因此需要同时回到原 Worker 版本并重新验证。若已写入新数据或有既有对象依赖，停在恢复点分析，走备份恢复或前向修复。

## 验证

- `npm run check` 退出码 0，现有 React 与类型断言 lint 警告仍可见。
- Cron、readiness、通知去重/退避、D1 fixture 和出口策略的聚焦测试 58/58 通过。
- `git diff --check` 通过。测试时工作树无 `.dev.vars`。
- `npm test` 全量通过，130 个测试文件，1026 项通过，1 项跳过。

## 分支提交

- `0f99a77` 初始缺表修复及账本 SQL 生成器
- `8cbb0b0` Cron 配置、任务级状态与运行记录
- `f4ae8ed` 目录出口统一目标策略和回归测试
- `60d00ce` 从补建排除已确认退役表
- `ba28fbd` SQLite 修复对象集核验
- `ee71df7` D1 定时备份脚本、恢复演练及 hwsg 手册
- `668f0ef` Readiness 聚合和 Telegram 告警

- `c8dd583` 迁移与 Cron 管理接口测试夹具
- `6eefd4d` Wrangler SQL 恢复顺序
- `1f9fb64` 无人值守的 Wrangler D1 导出配置
