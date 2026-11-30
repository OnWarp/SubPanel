# SubPanel 统一订阅与模板绑定重构方案

> 开发实施规格 · 2026-11-24
> 仓库：OnWarp/SubPanel，main，读取的 Git Tree SHA：`7d5eb686242cc7749ea4314c3582beb63026561a`。
> 本文依据已读取的目录、关键迁移、类型及服务入口编写；未执行仓库测试，未核验的实现细节须在开发前确认。以下新增接口和字段是目标设计，不是现有实现。

## 1. 产品决策与范围

一人一链，模板多对多绑定，实时聚合。取消独立订阅的创建、复制、转移及用户切换功能。模板是唯一资源授权配置对象；用户与模板之间只保存实际有效期、状态和审计信息。同一用户同一模板只有一条关系。再次分配更新原关系；不同模板追加；明确的替换操作才解除旧模板。用户侧不展示模板名称、数量、来源、单项有效期，只展示统一订阅状态、最远到期时间及链接/客户端导入。保留面板域名与订阅域名分离、主订阅域名展示及管理员控制客户端列表。

专属配置统一通过专属模板实现，不保留手动子订阅。专属模板必须限制为指定用户，不可公开兑换或分配他人。管理员可从用户详情创建专属模板并绑定，仍复用同一服务。

## 2. 仓库现状与改造边界

| 已读取的源码或迁移 | 现状及影响 |
|---|---|
| `worker/delivery/schema.ts` | Subscription 包含 userId（可空）、groupIds、nodeIds、templateVersionId、tokenHash、encryptedToken、planId、限额、有效期、defaultClient、revision；DeliverySnapshot 持有 subscriptions 数组；CompiledArtifact v2 按订阅版本标识 |
| `migrations/0021_subscription_v2_p1.sql` | subscription_creation 保存来源及幂等信息 |
| `migrations/0022_subscription_v2_p2.sql` | entitlement_templates、不可变 entitlement_template_versions、subscription_template_origins、subscription_nodes；现有触发器限制来源版本及节点组删除 |
| `migrations/0023_subscription_v2_p3.sql` | 兑换批次绑定模板版本；兑换记录依赖 subscription_id 和 issued_subscription_id 的唯一约束 |
| `migrations/0025_core_g.sql` | compile_jobs 支持批量操作；compile_job_items 依赖 subscription_id；conversion_rule_version_snapshots 属于转换体系 |
| `worker/delivery/routes.ts` | 管理端创建、复制、转移、修改、删除、重置 Token；用户端列表、详情及按 ID 重置 |
| `worker/delivery/compiler.ts` | selectedNodes、resolveEntitlement、renderResolvedSubscription 等入口；需保留现有授权限制与格式诊断 |
| `worker/delivery/plans.ts` | grant/renew/switch/revoke、试用、计划摘要；存在流量/速度/设备限制 |
| `worker/redemption/service.ts` | confirmRedemption 调用 createSubscription |
| `worker/shares/service.ts` | 分享依赖 subscriptionId、原订阅权限和原链接 |
| `src/features/delivery/MySubscriptionsPage.tsx` | 按 subscription/share 查询参数选择订阅 |
| `src/features/delivery/plan-types.ts` | Plan 包含 groupIds、durationDays、trafficGb、speedLimitMbps、deviceLimit |

开发前固定 commit SHA（Git Tree SHA 不等同于 commit SHA），列出所有 subscriptions、subscriptionId、planId、templateVersionId、tokenHash 的引用、路由挂载、外键、触发器、KV/R2/缓存键、备份和定时任务。不得仅凭本文示例路径机械替换。保留现有 Hono、Zod、D1、React 及 renderer 体系，不引入新的框架。

## 3. 目标领域模型

```mermaid
erDiagram
    USERS ||--|| USER_SUBSCRIPTION_ACCESS : owns
    USERS ||--o{ USER_TEMPLATE_BINDINGS : has
    ENTITLEMENT_TEMPLATES ||--o{ USER_TEMPLATE_BINDINGS : grants
    ENTITLEMENT_TEMPLATES ||--o{ ENTITLEMENT_TEMPLATE_VERSIONS : versions
    ENTITLEMENT_TEMPLATES ||--o{ REDEMPTION_BATCHES : redeems
```

保留 entitlement_templates 与不可变版本表作为模板编辑、审计、回滚基础。绑定只引用 template_id，运行时读取当前发布版本；不复制配置，不固定旧版本。修改节点范围立即影响所有绑定用户；修改默认时长仅影响以后分配。禁用模板暂停资源，重新启用恢复未到期绑定；归档禁止新分配并停止输出，存在有效/未来绑定或可兑换批次时禁止归档，要求先处理依赖。禁止硬删除有历史引用的模板。

### 3.1 新表建议（下一可用迁移编号，当前为 0026）

```sql
CREATE TABLE user_subscription_access (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  encrypted_token TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  default_client TEXT NOT NULL DEFAULT 'generic',
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE user_template_bindings (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES entitlement_templates(id) ON DELETE RESTRICT,
  starts_at INTEGER NOT NULL,
  expires_at INTEGER,
  status TEXT NOT NULL CHECK(status IN ('active','paused','revoked')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, template_id),
  CHECK(expires_at IS NULL OR expires_at > starts_at)
);
CREATE INDEX binding_template_users ON user_template_bindings(template_id,user_id);
CREATE INDEX binding_user_status ON user_template_bindings(user_id,status,expires_at);
```

SQL 为目标草案：核验 users 实际主键、加密值序列化及 D1 迁移兼容性。复用现有 crypto 和 token hash 格式。模板增加 scope（shared/private）、owner_user_id（private 必填），由服务及数据库约束校验绑定对象。当前发布版本可通过现有最大版本号机制解析，发布操作必须原子更新模板 revision。模板配置沿用现有 schema 并扩展相对有效期、限额等；不新增平行模板表。

### 3.2 时间与状态

所有授权时间使用 UTC epoch 毫秒，API 输出 ISO 8601；有效区间为 [starts_at, expires_at)，NULL 为永久。天按 24 小时，月/年按 UTC 日历加法并将月末截断到目标月最后一天。限制最大时长和安全整数。过期是派生状态，不依赖 Cron。账户禁用/删除、访问开关关闭优先于模板和绑定状态。

用户摘要：存在有效绑定即 active；任何有效永久绑定则 permanent=true、expiresAt=null，否则取有效绑定最远到期。无有效绑定时区分 pending、expired、disabled、none；expired 可显示最后历史到期时间但不冒充当前有效期。节点为空不等同于授权过期，显示暂无可用节点。永久与无授权不可共用同一语义。

## 4. 绑定操作与兑换

| 操作 | 规则 |
|---|---|
| 首次绑定 | 使用当前模板默认时长或管理员指定时间 |
| 重复绑定 | UPSERT 同一行；默认重新计算，提交前展示新旧时间 |
| 续期 | max(now,旧到期)+时长；永久不缩短 |
| 替换指定模板 | 原子撤销旧关系并绑定新模板；若目标已存在，明确合并策略 |
| 整体替换 | 仅管理员明确确认；撤销其他关系并更新目标关系 |
| 暂停/恢复 | 不延长有效期；暂停期间时间继续流逝 |
| 解除 | 标记 revoked，历史留在审计；不删除 Token |

未来生效绑定续期以原到期为基准；禁止不明确的时间覆盖。管理员操作使用 expectedRevision 防止并发覆盖；批量操作按用户分项事务及幂等键执行。所有变更记录 actor、userId、templateId、前后状态/有效期、请求 ID，不记录凭据。

兑换批次改为引用 template_id，保存发行时承诺的时长/有效期规则（不是资源快照）。新码兑换按当前模板资源，使用发行时承诺时长；同模板默认续期，不新增绑定，不重置链接。禁用模板或禁止兑换时拒绝；普通兑换不得恢复管理员暂停/撤销的授权，需管理员处理或明确业务政策。过期但未暂停的绑定可重新生效。保留原有 code_id+user_id、user_id+idempotency_key 唯一约束、digest 与 replay_verifier。取消兑换记录对 subscription_id/issued_subscription_id 的唯一依赖，改为记录 template_id、绑定标识、兑换前后时间、历史发行 ID（仅历史）。同一绑定允许多个不同兑换记录。

D1 中核销条件检查、计数递增、绑定 UPSERT、回执、审计和 revision 更新必须在同一原子批次内；条件失败必须使整个批次回滚，不能只依赖 UPDATE changes=0 后再报错。使用数据库约束/触发器或经过测试的事务实现。并发不同码续期使用数据库当前值，禁止读旧值后覆盖。重放返回原回执，不再次续期。沿用现有兑换频控及密钥轮换。

## 5. 聚合与输出

新增 `worker/delivery/user-access.ts`、`bindings.ts`、`aggregate.ts`（建议命名），在现有 repository/service/compiler 中逐步替换旧输入。统一 resolver 输入 userId、now、catalog snapshot，输出有效模板、节点、状态、最远到期、nextTransitionAt、依赖版本和诊断。用户 API 只返回脱敏摘要。

1. 校验账户及访问状态；查询用户绑定与当前模板版本，过滤暂停、撤销、禁用、未生效、过期。
2. 对每个模板分别解析直接节点和动态节点组，复用 selectedNodes 与现有节点过滤规则。先执行该模板的授权限制，再取并集；禁止先合并组再做全局交集导致权限扩大。
3. 过滤禁用、删除及无效节点；先按内部 ID 去重，再按规范化连接参数指纹去重。认证、TLS、传输等差异必须保留；不按名称去重。指纹不写入公开日志。确定性排序（模板顺序、节点顺序、ID），重名稳定消歧。
4. 将聚合节点传给现有 renderResolvedSubscription / renderer；保留所有现有 clientId（mihomo、singbox、surge、loon、quantumultx、v2rayn、nekobox、shadowrocket、generic）、兼容性诊断和转换配置版本。禁止把多个完整客户端配置直接拼接。
5. 转换模板继续独立管理，按现有系统/客户端规则选取一个有效转换配置；不得由多个权益模板争夺全局转换配置。用户只拥有一个默认客户端偏好，显式合法 format 优先。

### 5.1 订阅计划与限额迁移（阻断项）

现有 plans 不是单纯的模板别名：包含流量、速度、设备限制及试用。资源范围并入权益模板；限额必须保留语义。建议第一阶段保留原计划策略作为模板关联的内部限制配置，不再暴露独立计划分配入口；迁移验证后再将字段并入模板版本。不得默认把限制相加或取最大值。逐模板执行流量资格，重叠节点仅在至少一个合法授权允许时输出；速度/设备限制若由节点服务端实施，须核验能否按用户/节点/授权表达。无法表达时拒绝冲突组合并要求管理员处理，禁止静默放宽。流量计量来源及历史账本保持不变，不能将多个授权的相同流量重复累计。没有真实计量时不伪造流量。订阅到期仅阻止配置获取，不能撤销已下载的共享节点凭据。

## 6. API 合约（建议，按现有路由前缀适配）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /api/user/subscription | 唯一摘要 |
| POST | /api/user/subscription/reset-token | 重置唯一 Token |
| GET | /s/:token | 聚合输出；保留现有公开路径形态或兼容路由 |
| GET | /api/admin/users/:id/template-bindings | 管理员绑定列表 |
| PUT | /api/admin/users/:id/template-bindings/:templateId | 绑定/续期/更新 |
| POST | /api/admin/users/:id/template-bindings/replace | 原子替换 |
| DELETE | /api/admin/users/:id/template-bindings/:templateId | 撤销 |
| GET | /api/admin/users/:id/subscription/preview | 聚合预览与诊断 |
| POST | /api/admin/users/:id/subscription/reset-token | 管理员重置 |

用户摘要示例：

```json
{"status":"active","expiresAt":"2027-02-24T00:00:00Z","permanent":false,"subscriptionUrl":"https://sub.example.com/s/TOKEN","supportedFormats":["mihomo","singbox"],"hasAvailableNodes":true}
```

绑定请求示例：`{"mode":"renew","expiry":{"type":"default"},"expectedRevision":3,"requestId":"..."}`。expiry 支持 default/duration/absolute/permanent；mode 支持 assign/renew/pause/resume；严格 Zod 判别联合，禁止未知字段。替换请求携带 oldTemplateId、newTemplateId、目标有效期和预期版本。冲突 409、参数错误 400、权限不足 403、不可见对象 404、限流 429；公开 Token 无效统一 404，合法但无有效节点采用现有客户端兼容的空输出或错误约定，禁止返回旧产物。错误码稳定且不泄露内部节点信息。

用户接口不返回绑定 ID、模板名、版本、单项到期。所有用户身份从 principal 获取，不能信任请求中的 userId。保留旧 API 只读兼容期，写入口统一切换；不得双写两套授权真相。

## 7. 编译、缓存及 Workers 安全

复用 artifacts.ts、compile-jobs.ts、compiler.ts、public-rate-limit.ts、fetch-stats.ts、links.ts；将编译对象改为 userId + client，而非 subscriptionId。CompiledArtifact 升级 schemaVersion，记录 userRevision、模板依赖版本摘要、catalogRelevantRevision、转换版本、rendererVersion、validUntil。旧产物不得当新产物使用。编译任务去重、限并发、限重试；批量操作任务与编译任务明确区分。模板修改不需要同步遍历所有用户；按需编译并可分批预热。

缓存键包含用户 ID、用户 revision、所有相关模板 revision（含禁用状态）、节点资源版本、转换版本、格式和 rendererVersion。读取缓存前必须验证 Token、账户状态和权威依赖版本；禁止以最终到期作为缓存 TTL。validUntil=min(默认 TTL, 最近有效授权到期, 最近未来授权生效)。到期边界重新解析，304/ETag 也必须先鉴权和检查有效性。编译结束再次核验版本和时间，过时结果丢弃。禁止跨用户复用含凭据产物；公开响应默认 private/no-store，内部缓存独立。旧 Token 重置后立即拒绝，不能依赖 KV 最终一致性。

沿用现有安全随机 Token、加密与 hash；仅授权 reveal 返回明文，禁止日志/错误/分析系统记录完整 URL。按 IP、Token 哈希、账户和全局预算限流，未知 Token 也限流；限制绑定数、节点数、输出字节、并发编译和诊断数量，具体阈值以压测及 Workers 配额确定（初始建议 32 绑定、2000 节点、2 MiB 输出，超限明确报错而非静默截断）。公开订阅请求不实时抓取上游；后台同步保留 SSRF 防护、重定向校验、超时和体积限制。数据库查询按用户索引，不加载全站订阅快照作为热路径。监控 CPU、D1 rows read、缓存命中率、429、编译失败和请求放大率。

## 8. 分享、试用、批量与周边功能

分享：新分享归属 userId，使用独立 share token，明确分享范围（统一订阅或受限模板范围），默认不允许导出用户原始 Token；所有分享输出与统一 resolver 共享授权过滤。旧分享不得自动扩大权限；迁移为受限范围或停用并提示重新创建。保留分享密码、截止时间、次数、管理员开关及现有权限检查。用户停用、授权到期、分享撤销立即影响分享。重置用户 Token 不必重置独立分享 Token，但旧原链接失效；明确提供撤销全部分享操作。

试用：`trialSubscriptionStatements` 改为注册时原子创建试用模板绑定及访问凭据，保留邀请、试用资格和时长覆盖。`operateSubscriptionPlan` 改为绑定服务适配层，逐步删除旧计划分配入口。

批量：`subscription-batch.ts` 与 `SubscriptionBatchJobs.tsx` 改为按用户绑定/续期/暂停/撤销；移除复制订阅和转移订阅。保留预检、分项结果、审计、失败重试及幂等。提醒任务按用户最远到期计算，模板部分到期不重复向用户推送独立订阅提醒。流量、获取统计按用户聚合，历史记录保留原 ID 映射。备份导入导出、软删除、账户恢复、注册、管理员删除、节点组删除触发器同步适配。转换规则版本表及转换功能不删除。

## 9. 前端实施与 UI/UX

延续现有设计 tokens、PageFrame、PageHeader、DataTable、EditDrawer、ConfirmDialog、StatusPill、CopyButton、EmptyState、InlineMessage。禁止新增多层卡片和大段解释。桌面表格、移动端平铺行，细线分隔；浅色/深色一致，键盘可操作、焦点恢复、加载/空/失败状态完整。

### 9.1 用户端

`MySubscriptionsPage.tsx` 重构为单一订阅详情（可保留旧文件/路由作为兼容入口）；删除订阅选择器、subscription 查询参数和模板信息。`HomePage.tsx`、`MinePage.tsx`、`MyNodesPage.tsx`、`UserSubscriptionPlan.tsx`、`home-traffic.ts`、`reminder.ts`、`client-import.ts` 全部消费同一摘要与聚合节点；旧计划卡片移除，客户端导入与下载仍受系统设置控制。兑换成功刷新摘要和节点缓存，不跳转到新订阅详情。分享抽屉改为统一入口。

```text
我的订阅
有效                         到期时间 2027.02.24
────────────────────────────────────────────
订阅链接
https://sub.example.com/s/••••••••      [复制]
[导入客户端]                         [更多 · 重置链接]
────────────────────────────────────────────
兑换订阅                                      ›
```

仅在无可用节点时展示简短状态；重置需要确认并提示旧链接失效。没有授权仍保留账户级链接，不显示模板详情。永久显示长期有效。所有格式使用同一 Token。

### 9.2 管理端

`EntitlementTemplatesPanel.tsx` 成为唯一权益模板管理入口；`PlansPage.tsx` 迁移后移除独立资源计划管理，转换模板 `src/features/system/Template*` 保留。`SubscriptionsPage.tsx` 改为用户授权管理入口或重定向用户管理；`UserManagementPage.tsx` / `UsersPage.tsx` 增加绑定入口。`NodeAssignmentPicker.tsx` 只用于模板编辑，不用于重复创建订阅。`SubscriptionDetailRows.tsx`、`plan-types.ts`、`entitlement-types.ts` 按新 DTO 清理。`navigation.ts`、`router.tsx`、`AppShell.tsx` 及移动导航统一调整；旧链接安全重定向。

```text
用户管理 / 用户详情
user@example.com                          正常
基本信息    订阅授权    操作日志
────────────────────────────────────────────
最远到期 2027.02.24      聚合节点 18
已绑定模板                           [+ 绑定模板]
基础模板          有效       2026.12.24       ···
高级模板          有效       2027.02.24       ···
────────────────────────────────────────────
统一订阅链接                              [复制]
节点预览                                      ›
```

绑定抽屉：模板搜索选择 → 有效期（默认/自定义/永久）→ 操作（追加/替换指定/替换全部）→ 预览影响 → 保存。重复模板自动进入更新模式。模板列表展示名称、资源数、绑定用户数、默认时长、状态；编辑发布前提示影响用户数，不强制逐用户确认。模板禁用/归档、整体替换、Token 重置为危险操作。管理员可从用户详情创建专属模板；不再提供独立订阅创建按钮。

## 10. 数据迁移与发布

### P0 盘点与预检

备份 D1 和相关存储；固定 commit、记录行数、外键、触发器、现有订阅输出和测试基线。导出脱敏迁移报告：孤立订阅、重复模板绑定、历史版本差异、计划限制、未来授权、分享、未使用兑换码、加密 Token 可恢复性。任何不明确权限合并必须阻断自动迁移。

### P1 增量建表与影子迁移

不删除旧表。建立新表、迁移映射（legacy_subscription_id → userId/templateId/迁移状态）、检查点。每批可重入、唯一键防重复。用户级 Token 生成一次；若只有一个旧 Token 且确认其范围等同新范围，可安全复用，否则生成新 Token。无用户归属订阅不自动分配，进入待处理清单。手动/旧订阅按规范化资源和限制创建共享或专属模板；默认专属，只有完全相同且管理员确认可共同维护时才合并。

旧模板版本若与当前版本资源或限制不同，迁移为独立兼容模板，不能直接绑定当前模板造成权限扩大/缩小。相同用户同一模板的重叠时间区间可合并为最大到期（永久优先）；不连续未来区间、不同暂停状态或不同限额不可粗暴合并，使用兼容模板或人工处理。保留历史来源、兑换回执、审计。旧兑换码承诺资源若不同于当前模板，迁移到兼容模板或经管理员明确处理；不静默改变已发行权益。

### P2 双读验证与切换

影子 resolver 比较旧订阅有效节点并集与新输出，检查有效期、状态、限制、各格式诊断；不向用户暴露影子链接。最终迁移时暂停旧写入口及旧批量任务，处理增量，校验后切换权威写入；避免非原子双写。启用新 API 和 UI，重新编译产物。旧 Token 在有限兼容期（建议 90 天）仅允许原授权范围与当前有效授权的交集，不能重定向到全量 Token；无法安全映射则停用。兼容期后移除旧入口。

### P3 清理

迁移 shares、redemption_records、compile_job_items、subscription_creation、subscription_template_origins、subscription_nodes、subscription_groups 等所有外键依赖后才允许删除旧 subscriptions 表及旧触发器。保留必要历史映射和审计。更新 schema bootstrap、迁移检测、备份恢复、测试 fixtures、文档。D1 表重建需按实际外键依赖顺序验证，不假定关闭外键即可安全删除。

### 回滚

切换前可回退旧读路径；切换后新绑定和兑换已发生，旧表不再完整，禁止直接部署旧 Worker。提供维护模式、向前修复或经验证的反向迁移，必要时恢复备份并对账切换后的写入。删除旧表前必须经过观察期、备份恢复演练及管理员批准。

## 11. 测试与验收

复用 `development/tests/node/subscription-migration.test.ts`、`development/tests/worker/migration-delivery.test.ts`、`migration-shares.test.ts`、`migration-accounts.test.ts` 等现有测试，新增 binding、aggregate、redemption concurrency、artifact invalidation、UI 测试。执行 package.json 中实际存在的类型检查、构建、测试命令及本地 D1 全量/增量迁移；不得假称已通过。

| 场景 | 必须结果 |
|---|---|
| 同用户同模板重复分配 | 仅一条绑定，Token 不变 |
| 不同模板绑定 | 节点并集，重复节点去重 |
| 模板发布新版本 | 所有绑定实时更新，原有效期不变 |
| 禁用/恢复模板 | 暂停/恢复未过期资源 |
| 部分到期、重叠节点 | 只移除失去全部授权的节点 |
| 永久、未来、月末、到期瞬间 | 正确状态及时间边界 |
| 整体替换、并发管理员操作 | 原子执行，冲突可见 |
| 多码并发、重复请求、核销失败 | 不超额、不丢续期、不重复核销 |
| 用户停用、Token 重置、304 | 旧凭据不能访问缓存 |
| 模板/节点/转换配置变化 | 旧产物失效，不跨用户泄露 |
| 旧链接和分享 | 不扩大历史权限 |
| 计划限额冲突 | 不静默放宽 |
| 迁移重试及恢复 | 无重复绑定、历史回执完整 |
| 各客户端及移动端 | 正确格式、无订阅切换、无模板泄露 |
| 压测与恶意请求 | 有界 CPU、D1 读取、响应体、并发和上游请求 |

## 12. Agent 实施顺序与交付

- PR1：依赖盘点、迁移预检、目标 schema、repository、时间规则和测试。
- PR2：绑定服务、统一 resolver、用户 Token、编译与缓存适配，影子验证。
- PR3：兑换、试用、计划限制、分享、批量、统计、提醒和审计。
- PR4：管理端与用户端 UI、导航、客户端导入、错误及空状态。
- PR5：生产迁移工具、兼容入口、压测、安全验证、发布与回滚文档。
- PR6：观察期结束后删除旧业务表和兼容代码。

每个 PR 附实际变更文件、迁移影响、测试结果、风险和回滚说明。不得为了快速完成而保留隐藏的子订阅创建逻辑；不得将转换模板误当权益模板删除；不得改变现有节点协议转换行为或扩大历史授权。最终唯一事实来源为用户与模板的绑定关系，独立订阅仅可作为迁移历史，不再参与正常业务。
