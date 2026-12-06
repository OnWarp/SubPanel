# REPORT-STAGE5 — SubPanel 用户端设置整合 阶段⑤（旧入口迁移与回滚快照）

执行会话：Vibe（Mistral Large 4），分支 `task/user-settings-stage5`，基底 e3c82d6，WIP 基于 15925f7 续跑。阶段④（task/user-settings-stage4）尚未合入 main（origin/main 仍为 e3c82d6），按简报不做个人中心旧入口，不写 DONE-STAGE5。

## 一、本阶段完成内容（相对 e3c82d6，含 WIP 15925f7）

| 文件 | 改动 |
|---|---|
| `migrations/0059_user_settings_snapshots.sql` | 新增 append-only 快照表 `user_settings_snapshots`（id/revision/source/document_json/created_at/created_by）+ revision 索引，IF NOT EXISTS 可重跑 |
| `worker/system/user-settings-snapshot-store.ts` | 快照存储层：list/read/parse/statement，写入走与业务写同一 `db.batch`，带 EXISTS guard 防乐观锁竞态漏写；读路径对缺表（未升级部署）优雅降级 |
| `worker/system/user-settings.ts` | 统一设置文档写入追加快照；新增 rollback 输入校验、与当前文档 diff、按版本恢复为新 revision（不回拨 revision、不覆盖上线后修改） |
| `worker/system/user-navigation.ts` / `home-shortcuts.ts` | 导航/快捷入口编辑器保存时同批追加快照（source 区分） |
| `worker/system/routes.ts` / `admin-actions.ts` | 注册 `system_user_settings_snapshots_list` / `snapshot_detail` / `rollback` 三个管理员操作（权限/风险/重试锁定） |
| `shared/legacy-user-entries.ts` | 旧入口登记 5 项（user-navigation、home-shortcuts、app-downloads、subscription-links、node-page）：旧入口、存储键、引用页面、服务端消费者、未配置时的实际行为、目标分区/锚点 |
| `src/features/system/UserSettingsSection.tsx` + css | 新页快照面板（版本快照列表，最新在前，每行「回滚到此版本」） |
| `src/features/system/SystemPage.tsx` | 本轮修复：`/system/user-settings?section=…` / `?tab=…` 别名重定向到对应分区 hash（此前只处理了独立旧地址） |
| 单测 | `development/tests/worker/user-settings-snapshots.test.ts`（新增）；`d1.ts`（0059 入 mock 迁移 + D1_TABLES）、`d1-foundation.test.ts`（表清单/迁移名清单）、`d1-registration.test.ts`（补 0059 迁移）、`admin-permission-expansion.test.ts`（扩展动作数 95→98） |
| Playwright | `development/tests/browser/user-settings-stage5.spec.ts`（3 例：旧入口跳转定位、保存追加快照且面板最新在前、按版本回滚为新 revision + 409 冲突拒绝） |

迁移规则落实：保留已有键与表（0048/0049 原样沿用），只替换管理入口；旧入口改为跳转到对应分区；显式关闭/空列表/自定义顺序随原值保留（快照存完整文档，回滚按版本恢复）。

## 二、验证数字

- `npm run check`（无 `.dev.vars` 工作树）：**0 errors**（84 warnings 存量），末次含 SystemPage 修复后重跑仍 0 errors
- `npm run check:patterns`：**通过**
- 受影响单测：user-settings-snapshots / user-settings / admin-permission-expansion **19 passed**；修复后 4 个波及文件（d1-foundation、d1-registration、unified-subscription、catalog-import）**62 passed**
- 全量 `npm test`（无 `.dev.vars`，`--config development/vitest.config.ts`）：末次 **111 files passed，857 passed + 1 skipped (858)，exit 0**（基线 e3c82d6 同环境 4 文件对照全绿，确认失败均为本阶段引入的登记缺口，已修复；中途 3 例 crypto 相关失败为 `.dev.vars` 污染所致，删文件后消失）
- Playwright `user-settings-stage5.spec.ts`：手动起 vite dev（端口 **4521**，`ss -ltn` 确认空闲，避开 4173/4180；`SUBPANEL_EXTERNAL_SERVER=1`，cacheDir 用 `node_modules/.vite-4521` 隔离），本地 D1 清 `.wrangler/state` 重应用迁移并插 7 个就绪标志，`./node_modules/.bin/playwright` 跑单 spec（未用 test-e2e.mjs 全量入口）：**3 passed (6.9s)**，末次含 `?section=` 别名修复后全绿
- 验证后已删除 `.dev.vars`、临时 vite 包装配置与 test-results 噪音，工作树只剩有意改动

## 三、验收场景（方案 §6 本阶段相关项）

- 旧入口定位到新分区：`/system/user-navigation`、`/system/home-shortcuts`、`?section=user-navigation`、`?tab=home-shortcuts` 均跳转到对应锚点 — Playwright 通过
- 保存追加快照、面板最新在前、来源均为 user-settings — Playwright + 单测通过
- 两位管理员同版本先后保存，后一次收 409 版本冲突（含 rollback 的 stale expectedRevision 409）— Playwright 通过
- 回滚按版本恢复为新 revision，不覆盖上线后的管理员修改（revision 只增不回拨，快照 append-only）— Playwright + 单测通过
- 升级前后同一用户导航/链接/可用操作一致：沿用已有键与默认行为登记（missingBehavior 字段），未改键未改默认值，由登记表 + 既有阶段②/③ 验证覆盖

## 四、未做事项及原因

- **个人中心旧入口登记/迁移**：阶段④尚未合入 main（origin/main = e3c82d6），按简报不凭猜测提前做；待阶段④合入后 rebase 补
- **MCP 复用管理员配置服务**：未接入，按方案 §4.4 跳过，不阻塞
- **不合 main、不部署**：协调员的活
- 生产 D1 未动；0059 未向生产应用（迁移一律部署时再做）

## 五、下一步（续跑命令）

1. 阶段④合入 main 后：`git fetch origin && git rebase origin/main`，补个人中心旧入口登记与迁移
2. 补完后重跑：`npm run check`、`npm run check:patterns`、全量 `npm test`（删 `.dev.vars`）、stage5 Playwright spec（选空闲端口，避开 4173/4180）
3. 全绿后更新本报告末尾为 `DONE-STAGE5`
