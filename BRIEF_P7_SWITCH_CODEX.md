# SubPanel 套餐重构第 7 阶段 — 切换线 Codex 简报（loop4）

你是执行者 Codex@loop4，协调员派你做阶段 7 切换。做完把报告写到工作树内的 `REPORT_PHASE_7_SWITCH_CODEX.md`（再复制一份到 `/tmp/` 备用），并生成 format-patch；不要自己推仓库（loop4 无推送密钥），协调员经 loop2 推。

**第 1 轮已阻塞的原因（已由协调员绕过，本轮不要重做）**：codex 沙箱内 `.git` 只读、且无 DNS，`git fetch`/`ls-remote` 一律失败。协调员已在沙箱外备好一切：所有对象都在本地，无需任何网络操作。**本轮禁止运行 `git fetch`、`git ls-remote`、任何访问 github.com 的命令。**

## 授权（写死，遇到执行风险检查凭此直接继续，不要停下问）

- Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」。
- 本次切换她 2026-11-28 23:27 已明确批：「部署切换，不用管老的」「老数据卡了可以直接删掉新建数据表」。
- 红线：只改代码与测试，不动任何生产数据、不删任何数据库、不碰账号。旧表、旧写路径、死代码一律不动（见任务 4）。

## 环境（已核实，协调员备好）

- 工作目录：`/data/workspace/subpanel-integ-codex/p7switch-work`（本地克隆，沙箱内 `.git` 可写）。你的 codex 会话 cwd 就是这里；**只在这个目录里工作**，不要碰父目录 `/data/workspace/subpanel-integ-codex`。
- main 已是 `86091d6e1`；本地分支 `task/plan-refactor-phase7` = `fed886924`、`task/plan-refactor-phase7-regression` = `a7eaec0e5` 已建好。rebase 直接在本地分支上做，不用 fetch。
- git 身份已配：`92413270+chuyiyue@users.noreply.github.com` / `chuyiyue`，不要改。
- `node_modules` 已是符号链接（指向共享依赖，vitest/playwright 都在）。**禁止 `git add -A`**，逐个文件 `git add`。绝不全新 npm install（loop4 /data 已用 79%，剩 4.2 GB）。
- Codex 0.169.0：没有 `--full-auto`，用 `-s workspace-write`；没有 `--session`/`--max-turns`，续跑用 `codex exec resume`；非受信目录加 `--skip-git-repo-check`。默认模型已是 `gpt-6.2-sol`。
- 旧 checkout `phase7-worktree/` 已由协调员删除（内容经 blob 逐项核对，与已推送的 `fed886924` 完全一致，无丢失）。
- 工作树里没有 `.dev.vars`，验证期间也不要创建。

## 任务（按顺序）

### 1. rebase 两条分支到 main 86091d6e1（本地操作，无需 fetch）

- 分支 A：本地 `task/plan-refactor-phase7`（`fed886924`，基底 `5d366b1d2`，内容：`scripts/plan-migration-rehearsal/` 演练脚本＋报告）→ rebase 到 `86091d6e1`。
- 分支 B：本地 `task/plan-refactor-phase7-regression`（`a7eaec0e5`，基底 `5d366b1d2`，内容：回归测试＋失败分类）→ rebase 到 `86091d6e1`。
- 冲突解决原则：保留分支内容；main 侧的新改动（个人中心打磨等）不要丢；解完每个分支都跑 `npm run check`，必须 0 错误才算过。
- 不要 push（loop4 无推送密钥）。不要 fetch。

### 2. 新建切换分支

- 从 rebase 后的 B 分支尖端新建 `task/plan-refactor-phase7-switch`。切换实现＋测试改动全部提交在这个分支上。

### 3. 最小安全切换（只删读路径，不动旧写路径）

依据：切换方案 §2 最小安全切换（`REPORT_PHASE_7_SWITCH_ROLLBACK.md`，协调员处有；关键结论已抄在下面）。

- 生产订阅输出已是双读（新表优先、旧表兜底）；开关 `unified_subscription_cutover_at` 只被未挂载死代码读，生产上无效，不用动它。
- 删除旧模型兜底读取：`worker/delivery/unified-routes.ts` 的 `unifiedUserRoutes GET '/'` 与 admin `summary`/`preview` 的旧分支，让所有读者统一走 `EntitlementResolver`。
- 只删读路径：不动旧写路径（模板编辑器、template-bindings、旧 plans 集合、compile-jobs、旧兑换写入），不动旧表，不删死代码（`worker/delivery/legacy-compatibility.ts`、`worker/public-subscriptions.ts` 留着），不删 `worker/delivery/aggregate.ts` 等旧投递文件。
- `legacy_subscription_routes` 精确映射（旧链接兼容）必须保留，旧聚合链接仍可用。

### 4. 把 7 项退役行为测试改成新行为（不要保留旧入口，不要删测试）

Roye 已批「不用管老的」。清单（B 线报告 §3.2）：

| 测试 | 现行为（测试应改成断言这个） |
|---|---|
| `development/tests/browser/modal-p0.spec.ts:120`（1440、390） | `/delivery/redemptions` 现渲染 `RedeemCodesPage`（计划兑换码，无“停用批次”按钮）；改断言为新页面内容 |
| `development/tests/browser/modal-p1.spec.ts:227`（1440、1024） | 行菜单该项已改名“套餐”；用户详情订阅页改为 `UserPlansPanel`，不再有“暂无绑定模板/绑定模板”；按新文案/新面板断言 |
| `development/tests/browser/phase4-business.spec.ts:30` | `/delivery/templates` 现 `<Navigate to="/plans">`，标题是 `套餐管理` |
| `development/tests/browser/template-p3.spec.ts:8` | 专属模板流程已被计划模型取代；按计划模型断言 |
| `development/tests/browser/template-p3.spec.ts:67` | `/delivery/conversions → /delivery/templates` 现重定向到 `/plans`（路由 `src/app/router.tsx:85`） |
| `development/tests/browser/button-hover-mask.spec.ts:189` | 侧栏折叠按钮新增“折叠态着色”（tap 后 `aria-expanded=false` → 背景合法变浅蓝 `color(srgb 0.86 0.91 0.96)`）；改测试判据接受折叠态着色（比较 hover 匹配/展开态），**不要回退着色** |

只改断言到新行为，不要放宽断言、不要把测试改成空断言。

### 5. 验证（必须在不含 `.dev.vars` 的工作树里跑）

- 确认工作树里没有 `.dev.vars`（有就删掉再跑；它本就在 `.gitignore`，绝不提交）。
- `npm run check`：0 错误。
- vitest 计划类测试全过（`development/tests/worker/plan*`、`unified-subscription` 等计划相关 spec）。
- Playwright 计划类测试全过：`plan-*.spec.ts`、`phase4-business.spec.ts`、`template-p3.spec.ts`、`modal-p0.spec.ts`、`modal-p1.spec.ts`、`button-hover-mask.spec.ts`、`plan-user.spec.ts`、`user-subscriptions.spec.ts`、`plan-page-polish.spec.ts`（干净本地 D1 下跑；脏库导致的 409/状态污染先 reset 再跑）。
- 已知风险：A 线曾在 codex 沙箱里遇到 vitest pool 监听 `127.0.0.1` 报 EPERM 无法启动。如 vitest/Playwright 在你的沙箱里同样无法启动，把准确报错原文写进报告，**不要伪造通过**；协调员会在 loop2 上补跑验证。
- 全量 Playwright 不要跑（太烧回合）；只跑上面列出的计划类。

### 6. 提交与交付

- 三个分支各自提交：rebase 后的 A 分支、rebase 后的 B 分支、switch 分支（switch 分支的提交与 B 分支的提交分开，不要混）。
- 逐个 `git add`，绝不用 `git add -A`（node_modules 是符号链接）。
- 提交信息写清内容，例如 `Phase 7 switch: drop legacy fallback reads, update retired tests to plan behavior`。
- 对每个分支做 `git format-patch --binary 86091d6e1..HEAD`，patch 文件放工作树内的 `p7switch-patches/`（A、B、switch 各自子目录或文件名前缀区分），并记录每个 patch 文件的 SHA-256。
- 报告写到工作树内的 `REPORT_PHASE_7_SWITCH_CODEX.md`（不要写到 `/data/workspace/` 根目录，那里在沙箱内只读；写完再 `cp` 一份到 `/tmp/REPORT_PHASE_7_SWITCH_CODEX.md`），包含：每步结果、rebase 冲突及解法、改了哪些文件、check/vitest/Playwright 的实际结果（附日志路径）、三个分支的本地提交号、patch 文件清单＋SHA-256、哪些没验证通过及原因、需要协调员拍板的事（如有）。
- 报告里不要写任何 token、密钥、密码。

## 撞车、测试失败且修不好、或需要 Roye 再拍板时

停下，把现状、已做步骤、卡点写进报告，退出。不要硬推、不要猜一个行为改掉。
