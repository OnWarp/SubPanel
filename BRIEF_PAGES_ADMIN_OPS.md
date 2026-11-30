# SubPanel 页面重构·线 C：管理端运营与系统页（codex@loop4）

仓库：/data/workspace/subpanel-pages-ops，分支 task/pages-admin-ops，基线取开工时最新 origin/main（报告里写明提交号）。

先读共同规格 BRIEF_PAGES_STYLE_CORE.md（worktree 内同名文件），按它重构以下页面，只改呈现与操作收纳：

- 管理端概览（数据卡收进同款卡片外壳，标题/数字层级按共同规格）
- 权益计划页（列表套表格范式）
- 工单页（列表套表格范式，详情/回复流程不动）
- 公告页（列表套表格范式）
- 知识库页（列表套表格范式）
- 客户端下载页（原 APP 管理，卡片外壳与分组留白向共同规格靠）
- 系统设置四子页（注册/邮件/订阅分发/运行状态：卡片外壳＋文字页签已由导航线落地，本轮统一表单分组、留白与主操作按钮位置；订阅分发里的模板区样式一并收拾，不改模板功能）
- 审计日志页（列表套表格范式）

交付：check/build 必须过，聚焦测试实跑，全量测试沙箱跑不了就写明未验证（集成复验）；提交到本分支；`git bundle create /tmp/pages-ops.bundle task/pages-admin-ops`（不要 push/scp）；写 REPORT_PAGES_OPS.md（逐页对照清单、窄屏取舍、测试结论、未验证项）；最后一行输出 CODEX_PAGES_OPS_DONE。
