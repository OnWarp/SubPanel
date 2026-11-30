# BRIEF：SubPanel 附加配置 P4 客户端验收准备线（agy@loop3）

规格以同目录的 `ADDITIONAL_CONFIG_PERFECT_PLAN.md`（Roye《SubPanel 附加配置完善开发方案》，基线 a818d3a7）为准，本简报只划本线的交付边界与红线。本线是 P4 的**准备**工作：P1+P2 还在另一条线开发中，本线把验收要用的内核、夹具和脚本先备齐并在基线上预跑，集成时直接拿来验。

## 工作区

- 机器：loop3；仓库：/data/workspace/subpanel-p4-prep（基线 origin/main a818d3a7）
- 分支：task/template-p4-prep
- worktree 根目录的 `BRIEF_TEMPLATE_P4_PREP.md` 与 `ADDITIONAL_CONFIG_PERFECT_PLAN.md` 是参考副本，**不要提交**

## 红线

- **只新增 `development/verification/` 目录下的文件**，一个现有文件都不许改（含 package.json、测试配置、任何源码）。唯一的例外：分支根目录的 `REPORT_TEMPLATE_P4_PREP.md` 随本线提交
- **禁止 `git add -A`**（仓库里 node_modules 可能是符号链接，add -A 会把链接当文件提交）：逐个 `git add` 本线新增文件
- mihomo 内核只从官方 GitHub releases（MetaCubeX/mihomo）下载，脚本里写死版本号与 sha256，校验和对不上立即停、不要换源硬下
- 夹具里的节点一律用示例假节点（example.com 域名、假 UUID/密码），不许出现任何真实节点、真实订阅地址或真实凭据
- 基线预跑结果如实记录：基线未实现 P1+P2 导致的失败标「基线未实现」，不许为了让表好看改脚本迁就基线

## 交付物

### 1. mihomo 内核准备脚本 `development/verification/mihomo/setup-mihomo.sh`

- 先查本机现成二进制（/usr/local/bin、/opt、/data、$HOME 下 find mihomo）：此前验 VMess alterId 时用过真核心，能复用就复用，脚本优先用 `MIHOMO_BIN` 环境变量指定的路径，其次现成二进制，最后才下载
- 下载路径：固定一个明确版本（脚本顶部 `MIHOMO_VERSION` 常量），从 MetaCubeX/mihomo 官方 releases 取对应平台包，sha256 写死在脚本里核对，对不上退出报错
- 脚本结尾打印 `mihomo -v` 的实际输出；报告里记录最终用的版本与路径

### 2. 验收夹具集 `development/verification/fixtures/`

每个场景一个模板文件（方案规定的模板格式：只含 proxy-groups / rules / rule-providers，动态节点用 `"$SUBPANEL_NODES"` 占位符），另配一份 `nodes.json` 示例节点名单（假节点）供运行脚本替换占位符，外加 `fixtures.json` 清单逐项写明：场景名、文件、预期结果（在哪一层放行或拦截：SubPanel 校验层 / 渲染层 / Mihomo 内核层）。

场景清单（方案 §4 与 §10）：

1. `valid-private-direct`：方案 §4 的 IPv4 私网直连示例模板（有效基线，应全程通过）
2. `dup-node-names`：示例节点名单里含重名节点，预期渲染层稳定改名后内核可过
3. `node-name-eq-group`：节点名与策略组同名，预期渲染层改名消解
4. `reserved-name`：节点名撞保留目标（DIRECT / REJECT / MATCH 等），预期渲染层改名消解
5. `dup-groups`：模板里两个同名策略组，预期校验层拦截并定位
6. `group-cycle`：策略组互相引用成环，预期校验层拦截
7. `bad-rule-target`：规则指向不存在的策略组，预期校验层拦截
8. `bad-cidr`：IP-CIDR 参数是错误网段，预期校验层拦截并定位行号
9. `unknown-ruleset`：规则引用未在 rule-providers 中声明的 RULE-SET，预期校验层拦截
10. `missing-match`：规则末尾没有 MATCH 兜底，预期校验层拦截
11. `unsupported-expr`：含逗号的正则（DOMAIN-REGEX）或逻辑嵌套等首版不支持表达式，预期校验层给出具体不支持诊断

### 3. 验收运行脚本 `development/verification/run-verification.sh`

- 一条命令跑完：`RENDER_CMD` 做成可配置变量/参数（占位符 `{fixture}` 与 `{out}`），集成时填公开订阅路径或本地渲染 harness；未设置时用脚本内置的朴素替换（把 `"$SUBPANEL_NODES"` 换成 nodes.json 的示例节点名并注入示例 proxies）只供内核结构检查，并在结果表里把渲染列标明是朴素替换
- 每场景流程：渲染产出 YAML → `mihomo -t -f <out>` 内核检查 → 对照 fixtures.json 的预期判读
- 输出结果表（Markdown）：场景 / 预期 / 实测（校验层、渲染层、内核层分别什么结果）/ 通过与否
- 现在就在基线代码上预跑一遍完整流程，把结果表存成 `development/verification/baseline-results.md`：基线没有 P1+P2 的校验与渲染入口，校验层/渲染层预期达不到的项标「基线未实现」，内核层结果照实写

### 4. 报告 `REPORT_TEMPLATE_P4_PREP.md`（分支根目录）

写明：mihomo 内核版本与路径、夹具清单与各自预期、基线预跑结果概要（细节指向 baseline-results.md）、**集成时的确切运行命令**（setup 脚本怎么跑、RENDER_CMD 集成后填什么、结果表怎么判读）、未做/存疑项。

## 收尾

- 提交信息说清是 P4 验收准备线；提交前 `git status` 确认只有本线新增文件
- push 远端分支 task/template-p4-prep；loop3 若无 GitHub 推送通道：`git bundle create /tmp/template-p4-prep.bundle task/template-p4-prep ^a818d3a7`（基线哈希用完整值），试 scp 到 hwsg（root@124.243.179.34:/root/incoming-template-p4-prep.bundle，本机 SSH 公钥已在 hwsg 授权），传不上去就把 bundle 留在 /tmp 并在报告与收尾输出里注明路径
- 全部完成时在输出最后一行打印 `AGY_P4_PREP_DONE`
