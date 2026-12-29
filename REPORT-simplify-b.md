# 线 B 报告：套餐 / 用户 / 上游合并

分支 task/simplify-plan-user-upstream，基线 origin/main 025b810。Codex @ box3 实现主体，额度在 e2e 收尾时耗尽（EXIT:1，未提交），协调员补跑验证、写报告、提交推送。后端数据模型与旧表未动，无 migration，无生产数据操作，未真实开通，自动开通默认值未改，未合 main，未部署。

## 改了什么

### 套餐一页（/plans）
- 列表点开同页编辑对话框，不再跳独立编辑入口；编辑收敛为名称/价格/地区/每槽流量+设备/切分槽数，枚举项下拉。
- 供应模板字段直接长在套餐编辑里（SupplyTemplates 改为套餐内嵌供应区），数据仍走原模板表与原 API；成本与毛利按供应月价、槽数、套餐时长自动计算展示，算不出显示 —。
- 静态节点收进折叠区（details，默认折叠），选节点功能保留。

### 用户一页（/users）
- 列表点开同页详情，含套餐/槽位/地区/用量/到期；槽位不再独立页签，只出现在用户详情，含换地区等槽位操作（三点菜单）。
- 发放套餐为页主按钮；兑换码、批量任务、邀请、回收站收进页级三点菜单，兑换码在 /users?panel=codes 同页打开（旧路由 /delivery/redemptions 保留）。
- 续费/暂停/释放等既有用户套餐操作保留在详情内（UserPlansPanel）。

### 上游一页（/operations/providers，标题改「上游」）
- 删除供应池/槽位/模板/用量成本四个页签入口；账户卡片（余额、测试连接、自动开通开关、编辑/删除进三点菜单）与供应池列表同页，池点开看槽位详情，用量与成本并入池详情展示。
- 目录方案收进折叠只读区（供应区 details）。
- 旧 tab 参数（?tab=供应池/槽位 focus）仍可定位到对应池/槽位，旧路由不删。

### 测试
- 新增 development/tests/browser/simplify-b.spec.ts（390/1280 双宽：套餐同页编辑、静态节点折叠、用户同页详情与槽位换地区、兑换码同页入口）。
- 更新 13 个 browser spec 与 2 个 ui test 的旧页签/旧文案断言到新一页结构，未删用例过关。

## 测试实测（协调员补跑，box3 worktree）
- npm run check：通过，0 errors，98 warnings（oxlint 既有警告量级）。
- npm test -- development/tests/ui：15 文件 64 测试全过；其中 distribution + users-page 两文件 11 测试全过。Codex 额度耗尽前日志另有 17 文件 70 测试全过一轮。
- e2e（mock API + 外部 vite 4276，CHROMIUM_PATH=/usr/bin/chromium）：simplify-b + provider-pools「供应池和槽位操作」+ modal-p1「user plans」共 7 测试全过（52.1s）。Codex 期间另有一轮 21 passed；全量 e2e 未跑（多线并行抢 4173 且额度耗尽），集成时建议全量补跑。
- 截图在 worktree screenshots/simplify-b/（plans/users/providers × 1280/390，共 6 张，324 KB），未提交进分支。

## 与线 A / 线 C 的文件边界冲突点
- 未改 router.tsx、navigation.ts、AppShell、admin-layout、dashboard、system、用户端 My* 文件；git diff 核对无边界文件。
- ProviderAccountsPage 移除了对 navigation 的 adminDomains/ModuleTabs 引用（页内运营页签），线 A 改导航时注意该页已无页内 tab，标题为「上游」。
- UserManagementPage 新增 ?panel=codes 同页兑换码入口，线 A 若改 /delivery/redemptions 跳转请指向 /users?panel=codes。
- PlansPage 点套餐改为同页编辑（URL 停在 /plans），/plans/:id 旧路由仍在 router 中，线 A 整合旧路由跳转时可指向 /plans。
- 共享组件未改；只改 plans/accounts(管理员侧)/providers 与 development 测试。

## 未做完 / 存疑
- 全量 e2e 与全量 vitest（含 worker 项目）未在本次跑完，集成合并前补跑。
- 成本毛利为预估分摊（永久套餐按 30 天），口径在 ⓘ 提示中，待 Roye 确认是否合意。
