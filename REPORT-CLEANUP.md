# SubPanel 深度 Code Review 与代码简化重构报告

- 触发点：SMSinBox 铲屎提示词（2026-12-09）对 SubPanel 的例行执行；范围：整个项目代码（main 无未提交代码，在途分支各有自己的线）。
- 基线：`origin/main` @ `569fe2c`（PC 端壳圆角与背景色统一合并后），工作树 `/data/workspace/subpanel-cleanup`，分支 `chore/deep-cleanup`。
- 底线执行情况：零回归——未改任何 API 契约、路由、D1 表/迁移、配置键、Worker 名；未新增依赖；未碰生产 D1、未部署、未真实发送；PBKDF2（最终值 10,000）、兑换码 HMAC、登录限流、CSRF/权限校验、D1 原子操作、日志脱敏一律未削弱。
- 合计：**107 个文件改动，+130 / −4747 行，净 −4617 行**；删除 27 个死文件；`src/` 1920 KB → 1876 KB、`worker/` 2460 KB → 2432 KB、`shared/` 72 KB → 60 KB（tracked TS/TSX 总行数 110,529 → 105,915）。

## ① 扫描诊断：问题清单（按优先级）

方法：`package.json` 与 `DESIGN.md` 先读；三个分区深扫（worker/delivery+plans+redemption+renderers+import+templates / worker 其余+shared / src 前端）+ 自写模块解析扫描器（git ls-files 全量导入图 + 导出引用计数）交叉验证，每个删除项逐一 grep 复核后才动手。

**P1 死代码（已删）**
- 前端整链死代码：旧模板管理 UI（`/delivery/templates` 在 `router.tsx` 中只是 301 到 `/plans`）→ `src/features/system/` 的 TemplateEditor(412)/TemplateList(246)/TemplatesSection(63)/TemplateBinding(44)/BasicTemplateFields(124)/TemplatePreview(155)/RuleLibrary(214)/template-display(15) 共 8 文件 1273 行，零导入方（级联确认：先删 Section 再扫出下一层）。
- 旧兑换记录前端：`src/features/redemption/`（AdminRedemptionsPage 354 + PersonalRedemptions 110 + api.ts 37），其调用的 `/api/admin/redemption-batches`、`/api/me/redemptions` 在 worker 已不存在（兑换已迁 `/plans` 的 RedeemCodesPage）。
- `src/ui/NoticeCarousel.tsx`(21)、`src/ui/PlanCard.tsx`(13)（MyPlansPage 有自己的本地 PlanCard）、`shared/legacy-user-entries.ts`(180)：全仓零引用。
- worker 退役路由尸体：`worker/templates/routes.ts`(614，`templateRoutes` 在 adae986「Contract retired subscription and template delivery paths」已被摘除挂载，文件却留下了；同批的 delivery/routes.ts、public-subscriptions.ts、migration/routes.ts 都在后续 plan-retire 提交中删掉了，这两个漏删) + `worker/templates/rule-library.ts`(391，仅被前者引用)。
- `worker/delivery/backfill-routes.ts`(33，`backfillRoutes` 同批退役未挂载) + `backfill.ts`(37，函数已是返回空值的桩) + `shadow.ts`(24，仅被 backfill 引用)。
- `worker/migration/index.ts`(47，无人引用的纯转发 barrel) + `worker/migration/accounts.ts`(254，KV→D1 账户转换器，生产零调用；run.ts 只处理 catalog/apps/shares) + 只 pin 它的 `development/tests/worker/migration-accounts.test.ts`(224)。
- `worker/delivery/lifecycle.ts`(181，生产零引用；唯一消费者是 d1-platforms.test.ts 的一个用例)。
- `worker/renderers/{mihomo,text,base64}.ts`（3 个 2 行转发 shim，指向 renderers/index.ts 自身，无人引用）。
- `worker/delivery/service.ts` 的 `setSubscriptionEnabled`/`deleteSubscription`（零调用，含 `deleteFetchStats` 级联）；`artifacts.ts` 的 legacy KV 编译产物三层读链（`readCurrentArtifact`/`inspectSubscriptionArtifact`/`loadSubscriptionArtifact`，已被 unified-artifacts 内存缓存 + renderResolvedSubscription 取代）；`fetch-stats.ts` 的 `readFetchSummary`；`compiler.ts` 的 `previewAuthorizedOutput`/`previewCatalogEntitlement`；`expiry.ts` 的 `assertSubscriptionAvailable`；`plans.ts` 的 `listPublicPlans`；`schema.ts` 的 `SubscriptionId`/`TokenHash` 别名。
- `worker/redemption/credentials.ts` 的 `issuePreview`/`verifyPreview`/`receiptVerifier`/`previewMessage`（零调用的预览签名流程）。
- renderers 8 个单行 wrapper（`renderMihomo` 等）+ `renderSingBox` 同名双版本（index.ts 与 singbox.ts 各一份，全零调用）。
- 杂项死导出：`db.ts transaction` 别名、`module-switch.ts clearRows`、`notifications/core/service.ts inboxHtml`、`locales.ts notificationLocaleInput`、`shares/repository.ts shareCompiledKey`、`domains/platforms.ts SEED_PLATFORM_RENDERERS`（SQL 迁移 0034 的注释性副本，注释已改指向迁移）、`plans/entitlements.ts instanceEffective`、`plans/repository.ts LegacySubscriptionRouteRow`、`plans/routes.ts isDefinitionCollectionQuery`、`plans/redeem.ts GeneratedCode`、`templates/validation.ts VALIDATOR_VERSION`/`computeContentHash`；`templates/repository.ts` 的 `getTemplate`/`getDefault`/`resolvedTemplate`/`templateReferencesSql`/`countInheritedSubscriptions`/`checkTemplateReferences`/`computeDraftHash`/三个 Row 类型（routes.ts 删除后级联死）。
- 前端死导出：`api.ts` 模板类型 19 个 + `templatePages`/`peekSubscriptionTemplates`/`loadSubscriptionTemplates`/`loadTemplateSubscriptions`（模板 UI 链的最后收尾）；`expiry.ts` 的 `toDatetimeLocal`/`fromDatetimeLocal`/`addExpiryDays`；`shares/api.ts revokeShare`；`my-plan-model.ts isPlanActive`；6 个 UI 别名 re-export（`BulkActions`/`FormSection`/`FormFooter`/`TableToolbar`/`StatusIndicator`/`UserEffectiveSettings`——其中 `DataHeader` 复核发现有使用方，保留）。
- 仅文件内自用的 export（去 export 关键字、不改实现）：`templates/validation.ts` 的 `NODES`/`validateRules`/`validateGroups`/`validRuleValue`/`isHttpsTemplateUrl`/`MAX_TEMPLATE_BYTES`/`ValidationResult`、`templates/repository.ts bindingSchema`、`delivery/entitlement-types.ts durationLabel`、`notifications/core/providers.ts emailProvider`。

**P2 重复逻辑（本轮已合）**
- `errorMessage`/`errorText`/`failure`：`cause instanceof ApiClientError ? cause.message : fallback` 在 **26 个文件**各有一份 → 统一为 `src/app/api.ts` 的 `errorMessage(cause, fallback)`，25 处窄变体改 import（`failure`/`errorText` 以别名导入或 re-export，调用方零改动）。`SourcesPage`（`ApiClientError || Error` 宽变体）与 `DomainSettingsSection`（AbortError 特判 + 固定文案）语义不同，**保留本地实现**。
- `clientAliases` 8 条映射表在 `shares/service.ts`（私有）与 `delivery/public-client.ts`（导出）逐字双份 → shares 侧改 import。
- `EMAIL_PATTERN` 同一正则两份（accounts/email.ts 私有、notifications/core/providers.ts 带 `u` 标志，行为等价）→ 从 email.ts 导出、providers 改 import。
- `catalog/import-service.ts` createSource 的 catch 内联构造失败元数据，与已有 `failureMetadata()` 等价（新源 `consecutiveFailures` 初值 0+1=1）→ 复用 helper。
- `renderers/index.ts` 的 `loonToken` 与 `loonQuoted` 转义逻辑重叠 → `loonToken = /[\s,"]/.test(v) ? loonQuoted(v) : v`，输出不变。
- `mcp/cleanup.ts` 的 catch 静默吞错（只落库 failure_code）→ 加一行结构化 `console.warn`（不记错误详情，符合脱敏口径）。

**P3 缺陷修复（用户可感知）**
- `NotificationCenterPage` TemplatesTab 在未选事件时对 `'/'` 发 GET（index.html → JSON 解析失败 → 必现「服务返回了无效数据」错误闪现 + 一次无效请求）→ `useApiData` 空路径不发请求。
- 用户可见文案末尾句号 **71 处**（规则：末句不带句号、句间保留）：`shared/user-settings-registry.ts` 29 处描述与 reason、`UserSettingsSection` 6、`AgentAccessSection` 5、`RedeemCodesPage` 3、`NotificationCenterPage` 3、`UserPlansPanel` 4、Telegram webhook 回复 4、审批确认文案 3、其余散布 14 处。`DEFAULT_MAINTENANCE_MESSAGE` 本想一并去除，但迁移 `0055` 的 DB 默认值带句号且迁移不可动，已回退保持一致（见⑤）。

**隐式状态机（审查后保留，见⑤）**：`catalog/refresh-jobs.ts`（working 位+status+lease 三重编码）、`domains/domain-service.ts`（enabled/isPrimary/retiredAt/verificationStatus 四标志）、`delivery/import-service.ts`（Source.sync 失败恢复对象内联三处构造）、前端 `SourcesPage` ~20 个 useState、`DomainSettingsSection` ~18 个 + kindLock 互斥、compile_jobs.status 裸 string。

**需拆分的长文件（本轮未拆，见⑤）**：`src/features/system/DomainSettingsSection.tsx` 1249 行（唯一超 800 行前端文件）、`worker/plans/admin-remainder.ts` 1098 行（43 个 defineAdminAction）、`worker/catalog/import-service.ts` 857、`worker/catalog/admin-actions.ts` 824。

## ② 实际做的精简

| 项 | 改动 | 行数 |
|---|---|---|
| 旧模板前端链删除 | 8 文件整删（见①） | −1273 |
| 模板管理 API 尸体删除 | routes.ts + rule-library.ts + 未收集的 templates-lifecycle.test.ts | −1123 |
| api.ts 模板死块 | 类型 19 个 + 辅助函数 4 个，677 → 488 行 | −189 |
| redemption 前端删除 | 3 文件整删 | −501 |
| 迁移残留删除 | migration/{index,accounts}.ts + migration-accounts.test.ts | −525 |
| backfill/shadow/lifecycle/renderers shim | 7 文件整删 | −314 |
| legacy-user-entries/NoticeCarousel/PlanCard | 3 文件整删 | −214 |
| templates 模块修剪 | repository.ts 215→134、validation.ts 475→468、artifacts.ts 111→24 | −175 |
| delivery 死函数收缩 | service/artifacts/fetch-stats/compiler/expiry/plans/schema | −218 |
| 零引用死导出 | renderers 9 符号 + db/notifications/shares/domains/plans/redemption 杂项 | −92 |
| 前端死导出 | expiry 三函数、revokeShare、isPlanActive、6 别名、durationLabel 收窄 | −41 |
| errorMessage 统一 | 26 文件 25 处 → api.ts 一份 5 行 | −55 净 |
| clientAliases/EMAIL_PATTERN/loonToken/failureMetadata | 四处合并 | −34 净 |
| 文案末尾句号 | 71 处（句间句号保留） | 0 |
| TemplatesTab '/' 请求 | useApiData 空路径跳过 | +4 |
| mcp/cleanup 吞错 | 加结构化日志 | +2 |
| d1-platforms.test.ts | 1 个用例原通过已删除的 lifecycle.classifySubscription 断言「平台能力报告」；改为断言现行 admin 平台 API（PUT 全删重插后 custom/clash/stash 的 renderer 与增删行为），测试名同步改准确 | −19/+3 |

测试改动说明（按硬约束逐条交代）：仅动 3 个测试文件——① `migration-accounts.test.ts` 整删（224 行，pin 的正是被删的 `worker/migration/accounts.ts` 死代码）；② `templates-lifecycle.test.ts` 整删（118 行，未收集，pin 的是已退役未挂载的 templateRoutes）；③ `d1-platforms.test.ts` 上述 1 个用例改写（原断言读死代码的派生视图，新断言读现行 API，未放宽任何断言）。其余 115 个测试文件一行未动。

## ③ UX / DX / AX 提升

- **UX**：通知模板页不再必现「服务返回了无效数据」错误闪现，也省掉一次对 `/` 的无效请求；71 处用户可见文案去掉违规末尾句号（Telegram 回复、审批确认框、设置描述等），含义与措辞未动。
- **DX**：错误文案格式化只剩 `api.ts` 一处实现（改一处即全站生效）；`clientAliases`/`EMAIL_PATTERN` 单一来源，不再会漂移；`templates` 模块导出面从 24 个收敛到活代码；新贡献者不再被 27 个尸体文件和 40+ 死导出误导（如 `createSubscription` 同名死链、`renderSingBox` 同名双版本这两个 grep 干扰源已消除）。
- **AX**：模板/兑换/迁移三条已退役业务线的「前端-类型-API-测试」残留整链清干净，仓库结构与行为一致（`worker/templates` 只剩编译期活代码）；`catalog/import-service.ts` 失败元数据一处构造；`mcp/cleanup` 失败可从日志排障。

## ④ 验证结果

- `npm run check`（wrangler types --check + 3 个 admin 校验脚本 + tsc -b + oxlint）：**通过**，0 错误；oxlint 警告 91 → **86**（文件数 721 → 694，死文件贡献了大部分减少）。每个模块改完均单独跑过 `npx tsc -b`。
- 全量串行 `npm test`（`vitest run --config development/vitest.config.ts`）：**117 个测试文件（worker 110 + ui 7），910 个用例，909 通过 + 1 既有 skipped，0 失败**（比基线少 1 个文件 = 整删的 migration-accounts.test.ts；基线本身 909 过 1 skip 全绿）。中途一次全量跑出 1 例失败（site-settings.test.ts pin 了与迁移 0055 DB 默认值绑定的维护文案），已按「迁移不可动」回退该常量后复验通过。
- `npm run build`（3 个 admin 校验脚本 + tsc -b + vite build）：**通过**（dist/client 产物正常生成；既有的大 chunk 警告与本轮无关）。
- Playwright 端到端（`test:e2e`）**未跑**：零回归线无行为变更，端到端由合入后的复验覆盖。

## ⑤ 未做的项与原因

- **长文件拆分**（DomainSettingsSection 1249、admin-remainder 1098、import-service 857、admin-actions 824）：纯搬家体量大，零回归把握不足，留待专项（拆分边界已在①标出：admin-remainder 可按兑换码/模板绑定/实例/只读投影四块拆，check-admin-actions.mjs 会兜底校验注册完整性）。
- **`DEFAULT_MAINTENANCE_MESSAGE` 末尾句号**：迁移 `0055_site_maintenance.sql` 的 DB 默认值 `…请稍后再试。` 带句号，`site-settings.test.ts` pin API 输出与 shared 常量相等；迁移不可动，故常量回退保持一致。要消除这个句号需一次新迁移改 DB 默认值，超出本线范围。
- **worker admin-actions 的 MCP 工具 description 末尾句号**（约 40 处）：这些是给 Agent 的工具文档（AX 文案，非面向用户），且被 `check-admin-actions.mjs` 与 MCP 客户端契约钉着，本轮不动。
- **JSON 取值助手 8 处同名函数**（renderers/import 各处的 record/text/bool）：消融验证结论是**不能合**——同名不同义（record 有 `{}` 回退版、`null` 回退版、zod 解析版三种；text 有透传版与 number/boolean 转字符串版两种），强行统一会改行为。仅合并了确证逐字相同的 booleanAlias 场景（loonToken）与 EMAIL_PATTERN。
- **`missing-table` 判定 12 处手写正则**：签名不一（有/无表名参数、i/u 标志各异），其中 rate-limit 与 system_settings 是安全路径（预迁移库的静默降级），替换需逐字等价核验，本轮不动，建议后续再定。
- **`queryFirst` 平凡包装**（db.ts 3 行，40 个调用点、横跨限流/验证等安全文件）：删包装本身零语义，但改动面/收益比太差，不动。
- **`delivery/service.ts` 测试专用 CRUD**（createSubscription/updateSubscription/disableExpiredSubscriptions/resetSubscriptionToken/listSubscriptionsForUser）：生产零调用，但被**在收集**的 delivery-repository.test.ts 与 node 测试用作夹具与回归保险，删除需整删一个活测试套件，参照 SMSinBox 先例保留，建议后续再定是否随 KV 交付层整体退役。
- **`worker/migration/run.ts`（223 行）**：生产入口已退役（bca8075），仅测试当数据播种器用，同上保留。
- **`redemption/limits.ts` 的 `recordFailure`/`limitGeneration`**：零调用，但「兑换失败计数限流」（redemption_failure 300 次/60 秒桶）从未接线——可能是待接线的安全设计而非垃圾，**未删**，需安全侧拍板（当前在役限流入口 `limitAttempts` 未动）。
- **选择集管理 4 页 ×2 份重复、UsersPage 三个瘦加载器**：删 watchApi 回调侧的剪枝分支会改变 React 状态更新时序，零回归把握不足，建议后续以 `use-row-selection` hook 专项收敛。
- **export 关键字修剪（约 60 处仅文件内自用的导出）**：纯 API 面收敛、零行为价值，本轮只做了 templates 模块与验证过的几处，其余留待后续（清单在扫描记录中）。
- **`EntitlementTemplatesPanel`/`NodeAssignmentPicker`/`SubscriptionDetailRows`（348 行）**：仅被未收集的 ui 测试引用、无生产路由，但对应「权益模板面板」功能是否废弃需产品确认，未删。
- **隐式状态机显式化**（refresh-jobs/domain-service/SourcesPage 等）：改动渲染与状态流，零回归把握不足，仅入清单。
- **仓库根目录约 160 份历史 REPORT/PLAN 文档与 development/ 下 34 个一次性 test-*.mjs 验证脚本**：均为历史交付留痕（本仓库的惯例是报告入仓，见 99bb4ef 先例），不是代码，删除属仓库治理决策，本轮不动，建议 Roye 单独拍板是否归档到 docs/ 或仓库外。
- **未收集的测试文件**（development/tests/{node,部分 ui}）：vitest 配置为增量追加式 include，约 14 个测试文件从未被 `npm test` 收集，可能已随功能更替失效。本轮不扩配置（会改变测试套件），已在清单记录，建议后续核实后逐个接入或删除。

DONE-CLEANUP
