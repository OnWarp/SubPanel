# 管理员上游页订阅来源

## 改动

- 在「上游」页恢复「订阅来源」区块，与 Mitce 并列。桌面和移动端共用现有来源列表、表单和对话框
- 新增来源时默认选中「远程订阅」，也可切换到手动文本或文件导入。列表展示同步状态和节点数，支持搜索、状态筛选、手动刷新和删除。刷新先预览差异，确认后才应用
- 在来源编辑中保留过滤关键词和入站重命名。请求头与过滤规则的说明收进 ⓘ。套餐详情中的来源自动纳入和出站重命名继续使用原有入口
- 移除「设置 → 更多」的来源管理入口。旧地址 `/catalog/sources` 保留查询参数并跳转到 `/operations/providers#subscription-sources`。概览和节点目录空状态中的来源链接也指向该区块
- 复用现有 catalog API、同步流程和数据表。手动同步没有新增 Cron。测试使用本地数据和模拟远程同步，未部署、未改动生产数据或金钥、未真实开通

## 节点目录

入口保留在「设置 → 更多 → 节点目录」。节点目录管理整个目录，包括手动导入和来自多个来源的节点。上游页聚焦供应账户与订阅来源，节点目录继续作为独立管理入口。

## 实测

| 检查 | 结果 |
| --- | --- |
| `npm run check` 和 `npm run build` | 均通过。构建保留现有的模块拆分和产物大小警告 |
| `npm test -- navigation-structure catalog-api plan-nodes spa-fallback source-egress provider-accounts` | 7 个文件，207 项通过 |
| `npm test -- --project ui navigation-structure plan-nodes-ui review-pr4` | 3 个文件，120 项通过，包含前一轮已跑过的导航和套餐节点测试 |
| `resource-cards.test.tsx` | 更新后的订阅来源用例通过。全文件 5 项通过、2 项失败。节点标题和行操作按钮的旧断言在基线 `81792c92` 复现 |
| Chromium 订阅来源布局 | 390 px 和 1440 px 两项通过 |
| Chromium 订阅来源操作 | 桌面和移动导航、设置入口去重、旧路由定位及筛选参数、差异预览与确认、节点计数、入站规则保存和删除均通过 |
| `admin-frontend.spec.ts` | 单独复跑 18 项通过，包含远程订阅新增、手动与文件导入、保存请求头和同步失败提示 |
| `mobile-nav.spec.ts` 和 `provider-accounts.spec.ts` | 分别 15 项和 2 项通过，包含上游导航高亮和 Mitce 账户管理 |
| `admin-list-actions.spec.ts` 通用页面布局 | 1440 px 通过。390 px 的节点目录、公告等既有布局断言在基线 `81792c92` 复现 |
| `phase4-business.spec.ts` | 本次改动相关的节点导入、预览和套餐创建步骤通过。套件停在普通用户注册后仍期待 `/home` 的断言，后续依赖步骤被跳过 |

## 提交与推送

- 实现提交 `ccc9db9bd9ebdf6a4fb7ac44c5dc93dde7724462`
- 浏览器测试补充提交 `fe6b9aa5466c1b93b2a0da2db8f6b110a7161a39` 和 `4081e978ad492c34e212524748ab7f6ef1377dc9`
- 代码已推送到 `origin/task/sources-upstream-block`。SSH 公钥认证失败后使用现有 GitHub CLI 凭据，经 HTTPS 推送到同一远端
