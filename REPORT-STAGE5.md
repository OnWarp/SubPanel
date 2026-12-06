# REPORT-STAGE5 — SubPanel 用户端设置整合 阶段⑤（旧入口迁移与回滚快照）

执行会话：Vibe（Mistral Large 4），分支 `task/user-settings-stage5`，基底 baa5952（阶段④已合入 main），由 e3c82d6 rebase 而来；WIP 基于 15925f7 续跑，续跑会话完成改号与个人中心登记。阶段④（task/user-settings-stage4）已合入 origin/main = baa5952，个人中心旧入口登记已补。

## 一、本阶段完成内容（相对 baa5952，含 WIP 15925f7 续跑）

| 文件 | 改动 |
|---|---|
| `migrations/0060_user_settings_snapshots.sql` | 新增 append-only 快照表 `user_settings_snapshots`（id/revision/source/document_json/created_at/created_by）+ revision 索引，IF NOT EXISTS 可重跑；**续跑改号**：原 `0059_user_settings_snapshots.sql` 与阶段④已合入的 `0059_user_mail.sql` 同号，rebase 后改为 0060 |
| `worker/system/user-settings-snapshot-store.ts` | 快照存储层：list/read/parse/statement，写入走与业务写同一 `db.batch`，带 EXISTS guard 防乐观锁竞态漏写；读路径对缺表（未升级部署）优雅降级 |
| `worker/system/user-settings.ts` | 统一设置文档写入追加快照；新增 rollback 输入校验、与当前文档 diff、按版本恢复为新 revision（不回拨 revision、不覆盖上线后修改）；rebase 后接收阶段④的 json_each 版 settingsStatement |
| `worker/system/user-navigation.ts` / `home-shortcuts.ts` | 导航/快捷入口编辑器保存时同批追加快照（source 区分） |
| `worker/system/routes.ts` / `admin-actions.ts` | 注册 `system_user_settings_snapshots_list` / `snapshot_detail` / `rollback` 三个管理员操作（权限/风险/重试锁定） |
| `shared/legacy-user-entries.ts` | 旧入口登记共 8 项：阶段①–③ 的 user-navigation、home-shortcuts、app-downloads、subscription-links、node-page 五项；**续跑新增个人中心三项**——`mine-entries`（四个展示入口，无旧管理入口、此前始终展示）、`redeem-allowed`（全站兑换策略，阶段④前仅入口显隐依赖、无服务端门闩）、`user-mail`（通知邮件总开关＋允许的通知项四项，阶段④前无发送路径），均以阶段④合入前代码（e3c82d6）与阶段④ diff 为准，目标分区均为个人中心 `mine`（`/system/user-settings#user-settings-mine`）；app-downloads 项备注更新为阶段④已接线 |
| `src/features/system/UserSettingsSection.tsx` + css | 新页快照面板（版本快照列表，最新在前，每行「回滚到此版本」） |
| `src/features/system/SystemPage.tsx` | `/system/user-settings?section=…` / `?tab=…` 别名重定向到对应分区 hash（此前只处理了独立旧地址） |
| 单测 | `development/tests/worker/user-settings-snapshots.test.ts`（新增）；`d1.ts`（0060 入 mock 迁移 + D1_TABLES）、`d1-foundation.test.ts`（表清单/迁移名清单，rebase 冲突已解：0059_user_mail 与 0060_user_settings_snapshots 并存）、`d1-registration.test.ts`（0060 迁移）、`admin-permission-expansion.test.ts`（扩展动作数 95→98） |
| Playwright | `development/tests/browser/user-settings-stage5.spec.ts`（3 例：旧入口跳转定位、保存追加快照且面板最新在前、按版本回滚为新 revision + 409 冲突拒绝） |

迁移规则落实：保留已有键与表（0048/0049/0059_user_mail 原样沿用），只替换管理入口；旧入口改为跳转到对应分区；显式关闭/空列表/自定义顺序随原值保留（快照存完整文档，回滚按版本恢复）；个人中心四展示开关与三项公共策略均为阶段①已登记键、阶段④只接线，无键名变更、无旧值搬迁，缺省即升级前有效行为。

## 二、验证数字（续跑会话，基底 baa5952，无 `.dev.vars` 工作树）

- `npm run check`：**0 errors**（84 warnings 存量）
- `npm run check:patterns`：**通过**
- 受影响单测（user-settings-snapshots / user-settings / admin-permission-expansion / d1-foundation / d1-registration / user-effective-settings / user-mail / plan-redeem）：**8 files，91 passed**
- 全量 `npm test`（无 `.dev.vars`，`--config development/vitest.config.ts`）：**112 files passed，868 passed + 1 skipped (869)，exit 0**（含阶段④合入新增的 user-mail / user-effective-settings / plan-redeem 用例）
- Playwright `user-settings-stage5.spec.ts`：手动起 vite dev（端口 **4531**，`ss -ltn` 确认空闲，避开 4173/4180；`SUBPANEL_EXTERNAL_SERVER=1`，临时包装配置 cacheDir 用 `node_modules/.vite-4531` 隔离），本地 D1 清 `.wrangler/state` 重应用迁移（含 0060）并插 7 个就绪标志，`PLAYWRIGHT_BASE_URL=http://127.0.0.1:4531` + 本地二进制 `./node_modules/.bin/playwright test` 跑单 spec（未用 test-e2e.mjs 全量入口）：**3 passed (6.7s)**
- 验证后已删除 `.dev.vars`、临时 vite 包装配置与 test-results 噪音，工作树只剩有意改动

## 三、验收场景（方案 §6 本阶段相关项）

- 旧入口定位到新分区：`/system/user-navigation`、`/system/home-shortcuts`、`?section=user-navigation`、`?tab=home-shortcuts` 均跳转到对应锚点 — Playwright 通过
- 个人中心登记项以阶段④合入代码为准：mine 四展示开关缺省全开（fail-open）、兑换策略缺省允许且阶段④前无门闩、通知邮件缺省关闭无发送路径——登记表 missingBehavior 与 e3c82d6 实际行为一致 — 已核对 diff
- 保存追加快照、面板最新在前、来源均为 user-settings — Playwright + 单测通过
- 两位管理员同版本先后保存，后一次收 409 版本冲突（含 rollback 的 stale expectedRevision 409）— Playwright 通过
- 回滚按版本恢复为新 revision，不覆盖上线后的管理员修改（revision 只增不回拨，快照 append-only）— Playwright + 单测通过
- 升级前后同一用户导航/链接/可用操作一致：沿用已有键与默认行为登记（missingBehavior 字段），未改键未改默认值，由登记表 + 既有阶段②/③/④ 验证覆盖

## 四、未做事项及原因

- **MCP 复用管理员配置服务**：未接入，按方案 §4.4 跳过，不阻塞
- **不合 main、不部署**：协调员的活
- 生产 D1 未动；0060 未向生产应用（迁移一律部署时再做，部署时先备份 D1 再单文件执行）

## 五、下一步（收尾协调员）

1. 合本分支到 main（阶段④已合，无同号迁移冲突，0060 为最新号）
2. 部署收尾：先备份生产 D1，再按新迁移流程单文件执行 `0060_user_settings_snapshots.sql`
3. 验证期结束后可按快照表注释清理快照行

DONE-STAGE5
