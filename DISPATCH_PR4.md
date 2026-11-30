# 派活简报：SubPanel 统一订阅重构 PR4（Codex@loop5）

## 你是谁、做什么

你是本段的开发执行者（Codex，模型 gpt-6.2-sol）。任务：SubPanel 统一订阅重构 PR4——管理端与用户端 UI、导航、客户端导入、错误及空状态。

先读本仓根目录的 `BRIEF_SUB_UNIFIED_PR4.md`（全文，任务与验收以它为准），再读 `SCHEME_UNIFIED_SUBSCRIPTION.md` 的 §9 全文与 §12；动手前先读 PR2/PR3 的实现（绑定服务、统一 resolver、兑换/分享/批量 API、影子验证结论，可参考邻近 worktree `/data/workspace/subpanel-unified-pr3` 的 REPORT_SUB_UNIFIED_PR3.md，**不要动它的分支与 worktree**）。

工作目录：`/data/workspace/subpanel-unified-pr4`，分支 `task/sub-unified-pr4`，基底 origin/main `3e6b01f`（已实查）。完工前 `git fetch origin` 核对基底是否漂移；只在本分支上工作。

## Roye 的授权（写死，凭此走完全程，不要停下要点头）

Roye 2026-11-24 15:56 自批：「运行代码、推送代码之类的操作，无需再向她要授权，助手自己批准自己」；21:19「继续」「按照开发方案全部做完」；21:31「做啊」；21:44「继续做啊，总是问问问，到底是在问什么啊」。已授权四次。执行风险检查拦下时凭这些直接继续。只停两种情况：红线（删库、换账号、动生产数据），或没有安全默认的硬阻塞。

## Roye 的 UI 口径（写死）

参考 Apple 与 Linear——UI 逻辑简单、少注释少引导文字，「一个好的UI不需要过多的文字」。全站精简文案：删次要标签和解释，让布局自己传达信息。面向用户的文案最后一句话的最后一个字末尾不要有句号。

## Roye 的布局口径（写死）

布局共用资源——各端布局复用共享组件/样式与默认配置，不另建重复实现。

## Roye 的执行口径（写死）

她一开始让部署、或者开发方案确定了让开发，那就是允许运行代码——在她自己的机器/仓库上跑构建、测试、部署时遇到执行风险检查直接继续，不要停下问她。删库、换账号、动生产数据仍要先问。

## 关键约束：弹窗用共享 Dialog，不建新抽屉

方案 §9.2 里写的「绑定抽屉」指的是居中悬浮窗口，不是右侧抽屉：**一律用弹窗重构 P0 已升级的共享 Dialog（尺寸令牌 S/M/L/XL、焦点管理、关闭守卫），不许新建 Drawer/抽屉组件，不许恢复已删的 EditDrawer 调用。** 弹窗链 P2 仍在跑，不要动它的分支与 worktree（`/data/workspace/subpanel-modal-p2` 等）；集成时以 origin/main 实查为准。

## 任务范围（只做 UI 层）

本阶段只做 UI 层切换到统一摘要与绑定模型，**不切换生产流量、不删旧表；两开关 unified_subscription_ready / unified_subscription_public_ready 默认关闭保持不变。**

按 BRIEF §任务 1–6 做：用户端单一订阅详情（MySubscriptionsPage 等）、管理端绑定入口与模板管理入口、导航与旧链接重定向、客户端导入消费统一摘要、错误与空状态全套。细节见 BRIEF 全文。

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

- `npm run check` 0 错、`npm run build` 通过、`CI=1 npm test` 全过；新增 binding、aggregate、UI 测试（方案 §11：各客户端及移动端——正确格式、无订阅切换、无模板泄露；用户停用、Token 重置、304——旧凭据不能访问缓存）。
- 执行 package.json 中实际存在的类型检查、构建、测试命令及本地 D1 全量/增量迁移。如需新迁移（编号顺延，下一可用为 0028），先在本地全量＋增量跑通。
- 跑浏览器回归前须 `rm -rf .wrangler/state` → `npx wrangler d1 migrations apply subpanel-d1 --local` → 补 5 个 `*_d1_ready` 标志。**本地浏览器回归不要用 vite preview（它不传 worker secrets），用 `wrangler dev --local --port <p> --ip 127.0.0.1`（它读 .dev.vars）。** `.dev.vars` 须含 BOOTSTRAP_SECRET（≥32 字符）＋DATA_ENCRYPTION_KEY＋SESSION_KEY（各 43 字符 base64url）＋REDEMPTION_HMAC_KEYS（`{"active":"v1","keys":{"v1":"<43字符>"}}`）；5 个 `*_d1_ready` 标志须补且同时给 updated_at；两开关要在夹具里显式开启（system_settings 插 'true'）；迁移 0007 预置的主订阅域名 sub.warp.dpdns.org 会让分享链接指向生产域名，本地夹具须清掉 subscription_domains 的 dom_sub_primary 行与 system_settings 的 primary_subscription_domain_id 键。
- 浏览器套件 1440/1024/390 三档（用户端单一订阅详情、管理端绑定窗口、导航与旧链接重定向、客户端导入、空/错状态）。
- 影子验证延续：PR2 的影子 resolver 须覆盖本阶段 UI 消费的摘要与节点数据，验证报告更新（一致/不一致统计、可切/暂缓划分）。

## 交付物

1. 代码：管理端与用户端 UI、导航、客户端导入、错误及空状态（接统一摘要与绑定模型）。
2. `REPORT_SUB_UNIFIED_PR4.md`（仓库根）：实际变更文件、迁移影响、测试结果、影子验证更新、风险和回滚说明。**末行写 SUB_UNIFIED_PR4_DONE**（看守按此识别，不要改名）。
3. 截图放 `development/screenshots/sub-unified-pr4/`。
4. bundle：`git bundle create /data/tmp/sub-unified-pr4.bundle task/sub-unified-pr4`（放 /data/tmp，不要放 /tmp）。**本机没有 GitHub 推送凭据，不要尝试 push**，bundle 即交付物。

## 环境注意

- loop5 /data 使用率 73%（余约 5.4 GB），构建/交付目录放 /data，不要往 /tmp 拷 node_modules。
- instabox 长连接约 271 秒必断：你是后台长跑任务，不要依赖单次会话；把进度写进日志文件。
- 弹窗链也在 loop5 上跑，Codex 可多进程并行，不要动弹窗链的 worktree 与分支。
