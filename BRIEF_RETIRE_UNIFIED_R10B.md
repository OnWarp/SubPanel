# SubPanel 旧计划操作栈退役 — 第十轮跟进简报 R10b（生产实测形态适配：0042/0043 必须按 PR6 收缩后的生产改）

你是本次任务的执行引擎（Codex@loop4，gpt-6.2-sol）。工作树：/data/workspace/subpanel-retire-unified，分支 task/plan-retire-unified，当前 HEAD 为 ff59b83（loop4）/ 1b07f1e（loop2，同树 c7902fdd）。基底 main 43f6269。不要动其他分支的工作树。

## 背景：R10 已做完，但生产实测拦住了部署

- R10 已提交：0043 回填＋d1-repository.ts / snapshots.ts 迁移＋0043 重放测试。`npm run check` 0 错误、78 警告。
- loop2 全量 vitest（`npm test`，即 `vitest run --config development/vitest.config.ts`）：**650 通过 / 1 失败 / 1 跳过（652）**，唯一失败就是本轮新增的 0043 重放测试（见任务 1）。
- 协调员 2026-11-29 用 hwsg 只读查了生产 D1（subpanel-d1，d8360141-8f44-4550-8656-5931231bb020），发现生产形态与分支迁移历史不一致，0042/0043 按现写法上不了生产（见「生产实测」）。本轮任务就是按生产实测改 0042/0043、修掉那 1 个失败，再验证。

## 授权（写死，遇到执行风险检查凭此直接继续，不要停下问）

Roye 的 blanket 授权——2026-11-24 原话「运行代码、推送代码之类的操作，无需再向她要授权，你自己批准自己」；2026-11-22「开发线做完就直接集成、推仓库、上线，不用等她逐句催」；2026-11-28 20:53 她再申「一直重复要权限，我明明授权了你还要」；2026-11-29 00:00 她两次明确「允许」「明确的允许你了」；2026-11-29 01:17 她令「清理冗余数据表」；**2026-11-29 15:07 她亲点「加迁移 0043 回填后再删」**。遇到执行风险检查时凭这些直接继续，不要停下问、不要回聊天要点头。红线不变：删库、换账号、动生产数据仍要先问——本次任务只改代码／测试／迁移文件，不对生产 D1 执行任何操作（不连远程 D1、不跑迁移、不删表）。

## Git 写操作禁令（重申）

**不要运行任何 git 写操作**（merge、commit、push、add、cherry-pick、rebase、checkout -b）。workspace-write 沙箱把 `.git` 设为只读。只改源码/测试文件、跑验证命令、写报告。提交与推送由协调员在沙箱外做。`git status`、`git diff`、`git log` 这类只读命令可以用。

## loop4 不能跑 Vitest（重申）

loop4 沙箱拒绝监听 127.0.0.1，Cloudflare 测试进程启动即 EPERM，全量跑 0 用例。**不要在 loop4 上跑 vitest**。你改完代码、跑 `npm run check`（0 错误）后写报告；协调员把改动经 format-patch 传到 loop2 跑全量 vitest，再把失败清单发回给你修。

## 生产实测（2026-11-29，hwsg 只读查询，已核实）

- **生产没有 `subscriptions` 表**（`SELECT count(*) FROM subscriptions` 报 `no such table: subscriptions`，`PRAGMA table_info(subscriptions)` 为空）。迁移历史里 0001 建了它、0014 是重建它（subscriptions_next → 改名回 subscriptions），0014 之后没有任何迁移删它，也没有任何迁移建 `legacy_subscriptions_archive`（0033 只在注释里提它：「production-shaped databases only」）。结论：生产是 PR6 收缩的手动形态——线上订阅被归档进 `legacy_subscriptions_archive`、再删了 `subscriptions` 表，迁移文件里没有这一步。
- 红线数据无损：plan_definitions 7 行、user_plans 4 行、redeem_codes 1 个、subscription_tokens 聚合未撤销 1 个；d1_migrations 0 行（生产迁移是手动逐文件跑的，与任务要求一致）。
- 14 张旧表在生产的行数：plans 1、plan_groups 1、subscription_groups 9、entitlement_templates 6、entitlement_template_versions 6、private_entitlement_templates 4、entitlement_plan_policies 0、user_template_bindings 4、user_subscription_access 1、redemption_batches 1、redemption_codes 1、redemption_records 1、binding_redemption_records 0、legacy_subscriptions_archive 4（sub_2、sub_5、sub_6、sub_7）。
- subscription_groups 9 行正好对应 4 个归档订阅：sub_2 有 grp_2/3/4（position 0/1/2）、sub_5 同样 3 行、sub_6 有 grp_6（0）、sub_7 有 grp_3/4（0/1）。
- `subscription_template_origins` 在生产是**空表（0 行）**——不能拿它当版本来源。
- `unified_subscription_mappings` 4 行，template_id 与归档订阅一一对应：sub_2→e15c9f01、sub_5→5c0b5a02、sub_6→9a22c67c、sub_7→560ece94（4 个模板都叫「迁移专属模板」，各只有 1 个 version_no=1 的版本：依次是 de67f915、fd8b58a6、1a25f89a、b1a1fc86）。
- 唯一 1 条 redemption_records 属于 sub_7 → batch 9ff7d9c8（template_name '111'，template_version_id ae94fab4，属模板 e035caed '111'）。注意 sub_7 的映射模板（560ece94「迁移专属模板」）与发码批次模板（e035caed '111'）**不是同一个**——回填优先级必须按 R10 报告定的「版本优先订阅模板来源、名称优先发码批次当时记录的名称」处理：sub_7 的版本应取批次版本 ae94fab4、名称取 '111'；sub_2/5/6 没有发码记录，版本取映射模板的唯一版本、名称取模板名「迁移专属模板」。
- 0043 要删的触发器/视图在生产都存在：entitlement_group_in_use、redemption_group_in_use、p5_membership_token_namespace、p5_plan_snapshots_no_update、视图 all_redemption_records。`shares` 存在（0 行）、`subscription_creation` 存在（3 行）、`system_settings` 存在（42 行）、`user_subscription_shares` 存在（0 行，仍是旧 schema：`template_id REFERENCES entitlement_templates(id)`，无 ON DELETE——0042 的重建正是要去掉这个 FK）。`p5_plan_snapshots` 存在但 0 行。`user_entitlements_legacy` 存在但 0 行。
- **旧表入边（0043 没处理，删表前必须解决）**：`unified_subscription_mappings.template_id REFERENCES entitlement_templates(id)` 且主键 `REFERENCES legacy_subscriptions_archive(id)`；`subscription_template_origins.version_id REFERENCES entitlement_template_versions(id)` 且主键 `REFERENCES legacy_subscriptions_archive(id)`。这两张表不在 14 张待删表里——只删 14 张会留下悬空 FK 定义。见任务 5。

## 任务 1：修 loop2 唯一失败（新增的 0043 重放测试）

- 失败：`development/tests/worker/legacy-template-metadata-migration.test.ts` > `replays 0043 and preserves Delivery ordering, issue-time provenance and P5 calendar duration`
- 错误：`D1_ERROR: error in trigger p5_membership_token_namespace: no such table: main.user_subscription_shares: SQLITE_ERROR`，堆栈在 `development/tests/worker/d1.ts:429` 的 `applyShareFkRetirement` 里 `applyD1Migrations` 应用 `0042_drop_legacy_share_fk.sql` 时抛出（测试文件第 59 行调用）。
- 分析方向：0041 建的 `p5_membership_token_namespace` 触发器（BEFORE INSERT ON p5_membership_tokens）引用了 `user_subscription_shares`；0042 重建该表时先 `DROP TABLE user_subscription_shares` 再改名回来——找出在应用 0042 过程中是什么触发了该触发器、为什么表会不存在，并修掉。不要放宽断言、不要删测试凑数。注意：生产上同样的触发器＋同样的表都存在，0042 上生产时不能重现这个问题——修法必须同时保证生产可应用（见任务 2）。

## 任务 2：改 0042，让它能上生产（本次特许改 0042 文件）

- 0042 里 `ALTER TABLE subscriptions ADD COLUMN historical_plan_id … DROP COLUMN plan_id …` 一段在生产必失败（表不存在）。R10 简报「不要改 0042」的前提是「0042 仍有效」，现生产实测证明该段无效，特许修改。
- 要求：去掉或重构 subscriptions 一段（写清原因：该表已在 PR6 收缩中手动归档并删除，数据在 `legacy_subscriptions_archive`；0014 只是重建，没有删表迁移）。**保留** 0042 的 user_subscription_shares 重建（去掉 `template_id REFERENCES entitlement_templates(id)` 的 FK）和 entitlement_group_in_use 触发器重建两部分。改完后 0042 必须同时满足：①能在生产形态的库上应用（无 subscriptions 表）；②现有应用 0042 的测试仍通过（先查哪些测试调 `applyShareFkRetirement` / 直接应用 0042，相应调整 fixture，不要为过测试放宽断言）。

## 任务 3：按生产实测重写 0043 的 Delivery 回填

- 现 0043 的问题：① `delivery_group_order` / `delivery_template_provenance` 的 FK 写的是 `REFERENCES subscriptions(id)`——生产无此表，FK 悬空；②回填 `delivery_template_provenance` 用 `FROM subscriptions s … JOIN entitlement_template_versions v ON v.id=coalesce(o.version_id, b.template_version_id)`——生产无 subscriptions 表整句失败；即使有表，`subscription_template_origins` 为空、只有 sub_7 有发码记录，JOIN 会丢掉 sub_2/5/6 三个订阅的来源（现写法只能回填 1 个）。
- 重写：Delivery 回填的订阅身份以 `legacy_subscriptions_archive` 为准（生产 4 个归档订阅就是全部）；分组顺序直接读 `subscription_groups`（9 行）；版本来源优先级：发码批次版本（redemption_records→redemption_codes→redemption_batches，有记录时）优先于映射模板版本（unified_subscription_mappings.template_id→其唯一版本）；名称来源：有发码批次时取批次当时记录的 template_name，否则取映射模板的 name。FK 改指 `legacy_subscriptions_archive(id)`。其余部分（plan_template_history、plan_batch_history、template_duration 补齐、p5_plan_snapshots 列替换、触发器处理）保持 R10 设计不变，除非生产实测证明另有问题。
- 新增生产形态测试：fixture **不要建 `subscriptions` 表**，按生产数据造 4 个归档订阅、9 行 subscription_groups、4 行 mappings、1 条 sub_7 发码记录、6 个模板版本；依次应用 0042 再 0043（各应用两次，验证幂等）；断言 delivery_group_order 9 行且顺序与 subscription_groups 一致、delivery_template_provenance 4 行（sub_7 名称 '111'、版本 ae94fab4；sub_2/5/6 名称「迁移专属模板」、版本依次为 de67f915 / fd8b58a6 / 1a25f89a）、plan_template_history 6 行、plan_batch_history 1 行、缺 template_duration 的定义已补齐、p5_plan_snapshots 的 template_version_id 已是纯文本列。

## 任务 4：清掉 `worker/delivery/d1-repository.ts` 里残留的 `subscriptions` 表引用

- R10 后的 `worker/delivery/d1-repository.ts` 仍有 `subscriptions` 表引用（约第 83、96、222、226、258 行：`DELETE FROM subscriptions`、`FROM subscriptions s LEFT JOIN subscription_creation sc`、取 max id、`INSERT INTO subscriptions`、`DELETE FROM subscriptions WHERE id NOT IN …`）。main 43f6269 的同文件也有同样引用（约第 90–157 行）——这是部署在生产的 P5 代码就带有的引用，而生产根本没有这张表。
- 查清这些引用所在的函数被哪些线上路由/调用链走到：如确认是死路径（生产流量走新模型，旧 Delivery 快照写路径已无调用方），就删掉这些引用（连同不再被调用的函数），并写清判定依据；如仍有调用方，改走生产真实来源（legacy_subscriptions_archive / 新模型），不要让线上代码继续查一张不存在的表。`worker/templates/repository.ts:64` 与 `worker/plans/memberships.ts:167` 里同类 `FROM subscriptions` / `NOT EXISTS (SELECT 1 FROM subscriptions …)` 引用一并核查处理。
- 完成后重新全量 grep：`worker/` 源码里 `subscriptions` 表名（排除 subscription_groups / subscription_tokens / subscription_plan* / subscription_platform* / subscription_template_origins / subscription_creation 这些合法表名）与 14 张旧表必须零引用（豁免口径同 R10：迁移／回填测试 setup、历史迁移 SQL、docs/演练脚本除外；0043 自身回填测试的旧表 fixture 豁免）。

## 任务 5：处理两张非待删表的旧表入边 FK

- `unified_subscription_mappings.template_id REFERENCES entitlement_templates(id)`、`subscription_template_origins.version_id REFERENCES entitlement_template_versions(id)`（另两表的主键还 REFERENCES `legacy_subscriptions_archive(id)`，那张表也在 14 张待删表里——主键 FK 同样要处理）。
- 决定并实施其一：①在 0043 里重建这两张表，去掉指向旧表的 FK（主键改指新模型或去掉 FK，只留纯文本列；重建时必须保留现有触发器与索引，如 p5_member_guard_unified_subscription_mappings_* 与 p5_membership_token_namespace 依赖的列）；②或写明由协调员在删表步骤里执行（给出精确 SQL 与顺序）。选 ① 优先——删表步骤应只剩 DROP TABLE，不要再留手工改表。无论选哪个，报告里写清选择与理由，并在生产形态测试里覆盖（重建后行数不变、触发器仍在、再删旧表不报错——删表本身由协调员在生产做，测试里用同等顺序验证即可）。

## 验证与交付

- 验证命令（工作树里跑，不要创建 .dev.vars；node_modules 已是符号链接，不要重装）：
  - npm run check（须 0 错误）
  - **不要在 loop4 上跑 vitest**（EPERM，0 用例）。协调员在 loop2 验证。
  - git diff --check 通过（只读命令，可用）
- 写报告：覆盖工作树内 REPORT_PLAN_RETIRE_UNIFIED.md，内容：任务 1 失败根因与修法、0042 改动（删了哪段、为什么、测试如何适配）、0043 Delivery 回填重写（新来源与优先级、FK 指向）、d1-repository.ts 的 subscriptions 引用判定（死路径删除或改走新来源＋依据）、入边 FK 处理（选了哪种方案）、grep 结果（按「已清零／豁免／仍有引用」三栏列，含 `subscriptions` 表名单独一栏）、验证数字（check；vitest 由协调员在 loop2 跑，写「待协调员验证」）、残留问题（没有就写无）。如 1 个失败已修、0042/0043 均可在生产形态 fixture 上应用、grep 达标，报告末行写 RETIRE_UNIFIED_DONE；否则写 RETIRE_UNIFIED_BLOCKED 并列清残留。
- 更新状态文件 `STATUS_R10.md`（工作树内，末行状态标志同报告；注明 R10b 跟进内容）。
- **不要提交、不要推送**。不要提交本简报文件（BRIEF_RETIRE_UNIFIED_R10B.md）与 vitest 日志。
- 完成后在最后输出里报：改了哪些文件、check 结果、报告末行标志。

## 约束

- 只改本分支工作树内的文件。不要碰生产 D1，不要连远程 D1，不要删任何表，不要把迁移应用到任何 D1，不要跑任何迁移。不要改动 P5 迁移 0037–0041。
- 不要为过测试放宽断言；撞车、测试失败修不动、或需要 Roye 再拍板时，停下，把现状写进报告并结束（末行 RETIRE_UNIFIED_BLOCKED），不要硬推。
- loop4 磁盘较满（/data 86%，剩约 2.8 GB），不要产生大文件；日志放 /tmp。构建目录放 /data，不要往 /tmp 拷 node_modules。
