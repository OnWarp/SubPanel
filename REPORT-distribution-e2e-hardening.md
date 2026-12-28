# 分发全链路 E2E 加固

基线为 `origin/main` 的 `fde4f06`。分支为 `task/distribution-e2e-hardening`。

## 完成内容

- 新增 Worker 全链路测试。通过管理员 API 生成兑换码，用户携带 `regionPreference: jp-osaka` 兑换。验证槽位分配到所选地区，再由真实任务运行器调用 mock 开通及节点刷新 transport，验证 Mihomo 订阅和用户节点列表交付供应节点。
- 推进测试时钟至到期后，验证上游暂停调用、槽位进入 `expired`、订阅和节点列表清空。通过管理员续费入口延长原实例，验证恢复任务调用原网络、槽位 ID 和地区保持不变，原订阅链接重新交付供应节点。使用管理员入口是因为续费兑换码要求目标实例尚未到期。
- 复用发放测试的供应模板及交付测试的 mock transport 和静态节点夹具。wuyang 的 57 个静态节点在开通、到期及恢复后均通过 Mihomo 订阅全文逐字比对，节点列表 ID 及顺序也一致。全链路测试的出站 `fetch` 调用数为 0，自动开通仅在测试 D1 的 mock 账户启用。

## 发现及修复

修复前的测试实测，`jp-osaka` 槽位到期后续费创建了 `us-lax` 的新槽位。续费分配只查找仍在使用的槽位，漏掉了因到期暂停但仍保留网络和配额的槽位。

续费现在复用仍可恢复的到期槽位，原子更新其到期时间，并在生命周期任务完成前返回开通中状态。恢复任务从可用的历史到期槽位中选出一条网络，旧记录并存时也只恢复一条。现有交付测试覆盖了这一情形。此次改动沿用现有表结构和迁移。

## 实测结果

| 检查 | 结果 |
| --- | --- |
| `npm run check` | 通过。校验 208 个管理员 action，执行器边界有 1 个已记录缺口、0 个未解决路由，lint 有 98 条警告、0 条错误 |
| `npm run check:patterns` | 通过 |
| `npm test -- distribution- provider-delivery plan-redeem redeem-generate-body plan-lifecycle subscription-lifecycle` | 9 个文件、51 条用例通过，包含新增全链路测试 |
| `npm test -- distribution.test provider-pools provider-accounts` | 3 个文件、14 条用例通过 |
| `npm test -- provider-delivery` | 历史槽位断言补强后复跑，1 个文件、5 条用例通过 |
| `git diff --check` | 通过 |

## 未验证项

此次验证运行于本地 Worker、D1 和注入的 mock transport。真实供应商、生产 cron 和部署环境，以及 Playwright 浏览器流程均未验证。
