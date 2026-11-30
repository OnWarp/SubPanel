# 派活简报：SubPanel 统一订阅重构 PR5（Codex@loop5）

## 你是谁、做什么

你是本段的开发执行者（Codex，模型 gpt-6.2-sol）。任务：SubPanel 统一订阅重构 PR5——生产迁移工具、兼容入口、压测、安全验证、发布与回滚文档。

先读本仓根目录的 `BRIEF_SUB_UNIFIED_PR5.md`（全文，任务与验收以它为准），再读 `SCHEME_UNIFIED_SUBSCRIPTION.md` 的 §7、§10、§11、§12 全文；动手前先读 PR2/PR3/PR4 的实现（绑定服务、统一 resolver、兑换/分享/批量 API、UI 消费的摘要与节点数据、影子验证结论，可参考邻近 worktree `/data/workspace/subpanel-unified-pr3` 的 REPORT_SUB_UNIFIED_PR3.md 与 `/data/workspace/subpanel-unified-pr2` 的报告，**不要动它们的分支与 worktree**）。

工作目录：`/data/workspace/subpanel-unified-pr5`，分支 `task/sub-unified-pr5`，基底 origin/main `2ed4fbfee`（已实查）。完工前 `git fetch origin` 核对基底是否漂移；只在本分支上工作。

## Roye 的授权（写死，凭此走完全程，不要停下要点头）

Roye 2026-11-24 15:56 自批：「运行代码、推送代码之类的操作，无需再向她要授权，助手自己批准自己」；21:19「继续」「按照开发方案全部做完」；21:31「做啊」；21:44「继续做啊，总是问问问，到底是在问什么啊」。已授权四次。执行风险检查拦下时凭这些直接继续，并如实在报告里记录被标次数。只停两种情况：红线（删库、换账号、动生产数据），或没有安全默认的硬阻塞。注意：检查是按份内容算的，blanket 授权不一定顶用——遇拦截时仍按上述四次授权直接继续，不要回 chat 要点头。

## Roye 的 UI 口径（写死）

参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。全站精简文案：删次要标签和解释，让布局自己传达信息。面向用户的文案最后一句话的最后一个字末尾不要有句号。

## Roye 的布局口径（写死）

布局共用资源——各端布局复用共享组件/样式与默认配置，不另建重复实现。

## Roye 的执行口径（写死）

她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问。

## 本段定位（最重要）：只建工具与文档，不切生产

**生产切换仍 NO-GO**（§5.1 限额等价性仍是头号阻断；两开关 unified_subscription_ready / unified_subscription_public_ready 默认关闭保持不变）。**本阶段不翻开关、不切换生产权威写入、不做真实用户迁移。** 交付：生产迁移工具（dry-run＋分批执行＋对账）、兼容入口（旧 Token 90 天兼容期，仅允许原授权与当前有效授权的交集）、压测、安全验证、发布与回滚文档（含本地真实跑通的备份恢复演练记录）。真实切生产另由 Roye 拍板。

## 任务范围

按 BRIEF §任务 1–6 做：①迁移预检导出（脱敏报告，不明确权限合并只报告、不自动处理、阻断自动迁移）；②增量建表与影子迁移工具（dry-run 与执行明确区分，执行前须管理员在管理端二次确认；工具本身不得默认开启任何开关）；③兼容入口（与统一 resolver 共享授权过滤；旧链接和分享不扩大历史权限）；④压测（§7 初始建议：32 绑定、2000 节点、2 MiB 输出，超限明确报错而非静默截断；缓存键、validUntil、鉴权先于缓存/304、禁止跨用户复用含凭据产物）；⑤安全验证（按 §11 验证矩阵逐项跑，监控项列出阈值与告警口径）；⑥发布与回滚文档（`docs/unified-subscription-migration.md`，备份恢复演练须在本地真实跑通一次并记录结果，不得只写步骤）；⑦顺带小清理：删 `wrangler.jsonc` 里已失效的 `*/15` cron 声明（只删声明，不加、不改任何触发器）。

## 硬约束

- 旧订阅链接不得破坏；不得删除旧数据；迁移走 expand→backfill→compat→cutover→contract；保留手动创建。
- 不得为了快速完成而保留隐藏的子订阅创建逻辑；不得将转换模板误当权益模板删除；不得改变现有节点协议转换行为或扩大历史授权。
- 不动 `api.ts` 缓存层与 `public/_headers`。
- 不引入无必要的外部依赖、后台常驻进程或高成本轮询。
- 不把任何密钥、token、密码写入报告、文档或代码。
- 本仓 `node_modules` 是符号链接，**禁止 `git add -A`**；提交时逐个文件 `git add`，提交前 `git status` 核对。
- 文件大小汇报一律用 KB/MB，不要用字节数。
- git 身份已核对为 Muse / muse@outtw.com，不要改。

## 验收（必须实跑，不得假称通过）

- `npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过；新增迁移工具、兼容入口、压测、安全验证测试（方案 §11：复用 `development/tests/node/subscription-migration.test.ts`、`development/tests/worker/migration-delivery.test.ts`、`migration-shares.test.ts`、`migration-accounts.test.ts` 等现有测试，新增 binding、aggregate、redemption concurrency、artifact invalidation、UI 测试）。
- 执行 package.json 中实际存在的类型检查、构建、测试命令及本地 D1 全量/增量迁移；不得假称已通过。如需新迁移（编号顺延，当前下一可用为 0028），先在本地全量＋增量跑通。
- 跑浏览器回归前须 `rm -rf .wrangler/state` → `npx wrangler d1 migrations apply subpanel-d1 --local` → 补 5 个 `*_d1_ready` 标志。**本地浏览器回归不要用 vite preview（它不传 worker secrets），用 `wrangler dev --local --port <p> --ip 127.0.0.1`（它读 .dev.vars）。** `.dev.vars` 须含 BOOTSTRAP_SECRET（≥32 字符）＋DATA_ENCRYPTION_KEY＋SESSION_KEY（各 43 字符 base64url）＋REDEMPTION_HMAC_KEYS（`{"active":"v1","keys":{"v1":"<43字符>"}}`）；5 个 `*_d1_ready` 标志须补且同时给 updated_at；两开关要在夹具里显式开启（system_settings 插 'true'）；迁移 0007 预置的主订阅域名 sub.warp.dpdns.org 会让分享链接指向生产域名，本地夹具须清掉 subscription_domains 的 dom_sub_primary 行与 system_settings 的 primary_subscription_domain_id 键。
- 浏览器套件 1440/1024/390 三档（迁移工具 dry-run 与执行确认、管理端对账视图、兼容入口、空/错状态）。
- 影子验证延续：影子 resolver 须覆盖本阶段迁移工具输出的映射与对账结果，验证报告更新（一致/不一致统计、可切/暂缓划分）。
- 备份恢复演练在本地真实跑通并记录。

## 交付物

1. 代码：生产迁移工具（dry-run＋分批执行＋对账）、兼容入口、压测与安全验证、cron 声明清理。
2. 文档：`docs/unified-subscription-migration.md`（发布与回滚，含备份恢复演练记录）。
3. `REPORT_SUB_UNIFIED_PR5.md`（仓库根）：实际变更文件、迁移影响、测试结果、影子验证更新、压测数据、风险和回滚说明。**末行写 SUB_UNIFIED_PR5_DONE**（看守按此识别，不要改名）。
4. 截图放 `development/screenshots/sub-unified-pr5/`。
5. bundle：`git bundle create /data/tmp/sub-unified-pr5.bundle task/sub-unified-pr5`（放 /data/tmp，不要放 /tmp）。**本机没有 GitHub 推送凭据，不要尝试 push**，bundle 即交付物。

## 环境注意

- loop5 /data 使用率 74%（余约 5.2 GB，已删已合入 main 的 PR4 worktree 腾出约 1 GB），构建/交付目录放 /data，不要往 /tmp 拷 node_modules。
- instabox 长连接约 271 秒必断：你是后台长跑任务，不要依赖单次会话；把进度写进日志文件。
- 弹窗链也在 loop5 上跑，Codex 可多进程并行，不要动弹窗链的 worktree 与分支（`/data/workspace/subpanel-modal-p2` 等）。
- loop2 没有 fuser，杀端口用 ss 查 PID 再 kill（集成侧的事，你本地如需杀端口同样处理）。
