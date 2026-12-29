# SubPanel 上游探针数据补全

- 分支 `task/mitce-probe-data`
- 实现提交 `9ea74ecb7cfc503c5016895900a5195c25938bd6`，本报告随后单独提交

## 管理员 API 盘点

下表路径都相对于 `GET /api/admin/provider-accounts/:id`。

| 路径 | 盘点 | 本次接入 |
| --- | --- | --- |
| `/workspaces` | 已有，调用 `listWorkspaces` | 工作区名称、计费方式及基本订阅状态 |
| `/catalog/protocols` | 已有，调用 `getProtocols` | 查看城市对应的协议，模板使用所有候选地区共同支持的协议 |
| `/catalog/speed-options` | 已有，调用 `getSpeedOptions` | 按城市展示速率，模板使用所有候选地区共用的启用选项 |
| `/payg-rate` | 已有，调用 `getPaygRate` | 最低按量单价 |
| `/traffic-plans` | 缺管理员入口，已有客户端 `getTrafficPlan` | 新增只读入口，从首个未删除工作区读取方案目录及跨工作区的订阅摘要 |

并发 IP 复用已有 `/catalog`。新入口沿用管理员鉴权和现有 Mitce 错误映射，遵循已有的读取及写入审计规则。流量方案快照响应返回方案列表和工作区摘要。

## 页面与保存

- 已连接账户可查看工作区详情、订阅到期时间、上游流量档位及各周期价格、流量、网络和并发 IP 上限、速率上限。切换查看城市可读对应的协议和速率，速率与并发 IP 显示上游提供的加价。缺字段显示破折号，空目录显示对应空态，测试失败时显示原因和重试提示。
- 供应页及套餐入口共用模板表单。候选地区从目录添加，流量方案、协议、速率和并发 IP 从下拉选择。按量模式无需订阅档位。提交时 Worker 对新值和受地区变更影响的选项重新读取目录并校验，无效值返回中文错误。
- 老模板可保留原有选项并编辑其他字段。方案关联通过新增表与模板主表、审计记录同批写入。迁移 `0084_provider_template_traffic_plans.sql` 只新增表，本次仅对本地测试库应用。

## 改动文件

| 范围 | 文件 |
| --- | --- |
| 管理员 API 与校验 | `worker/providers/routes.ts`、`upstream-read.ts`、`mitce/types.ts`、`pools/routes.ts`、`pools/model.ts` |
| 供应页及模板 | `src/features/providers/ProviderAccountsPage.tsx`、`ProviderCatalog.tsx`、`provider-catalog.ts`、`SupplyTemplates.tsx`、`SupplyPanel.tsx`、`supply.ts`、`supply.css` |
| 迁移与路由登记 | `migrations/0084_provider_template_traffic_plans.sql`、`development/tests/fixtures/admin-action-mapping.json` |
| Worker 测试及夹具 | `development/tests/worker/provider-accounts.test.ts`、`provider-pools.test.ts`、`provider-catalog-fixtures.ts`、`provider-delivery-fixtures.ts`、`distribution-admin.test.ts`、`distribution-grant.test.ts`、`distribution-e2e.test.ts` |
| 浏览器测试 | `development/tests/browser/provider-accounts.spec.ts`、`provider-pools.spec.ts` |

## 测试实测

- `npm run check`、`npm run check:patterns`、`npm run build`、`git diff --check` 均通过。检查有仓库 lint 警告，构建有分块大小提示。
- Vitest 执行 `npm test -- provider mitce distribution plan- admin-permission-expansion`，22 个文件、309 项通过。
- Chromium 本地端到端回归运行供应账户、供应池、供应交付、分发运营和套餐管理 5 个 spec，10 项通过。额外运行套餐列表布局 spec，桌面及宽屏用例通过，390px 搜索框对齐断言失败。独立工作树在起点 `416aa5ec` 复现相同断言，右缘实测 378px、允许上限 375px。
- Worker 测试拦截 Mitce 客户端的出站请求，覆盖有效保存、无效方案/协议/速率/IP、服务端中文错误和旧模板兼容。浏览器测试使用目录与模板 API 的模拟响应覆盖页面、下拉、空态和表单错误反馈。

## 仍缺与交接

- Mitce 方案快照需要至少一个未删除的工作区。零工作区时显示真实空态。单个模板沿用一个速率标识，选择多个地区时需存在共用标识。
- 流量档位是已校验的模板配置。购买或续订档位、调整开通队列与线上实账验证留给后续工作。
- 本次使用模拟 Mitce 数据，未开通、未部署网络、未产生费用，生产数据及金钥未改动。分支交付给协调员集成，未合入 `main`，未部署。
