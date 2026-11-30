# SubPanel 页面重构·线 B：管理端资源与订阅页（codex@loop4）

仓库：/data/workspace/subpanel-pages-resources，分支 task/pages-admin-resources，基线取开工时最新 origin/main（报告里写明提交号）。

先读共同规格 BRIEF_PAGES_STYLE_CORE.md（worktree 内同名文件），按它重构以下页面，只改呈现与操作收纳：

- 分组页（分组列表与组内管理）
- 节点页（管理端节点列表）
- 来源页（订阅来源管理）
- 订阅管理页（管理端订阅列表与详情入口）
- 分享管理页（分享列表）

逐页套用：卡片外壳＋卡片头（标题＋该页主操作胶囊按钮）＋筛选行＋表格范式（两行主信息、状态圆点、行操作进 ••• 菜单、勾选批量沿用共同规格口径）＋卡片脚（总数＋分页）。详情/编辑仍走现有弹窗或页面，样式向共同规格靠，不改流程。

注意：订阅页有「720 阅读列去留」这个 Roye 尚未拍板的老问题——本轮不处理阅读列，只做外壳与表格范式统一，报告里注明未动。不碰渲染器、模板、分发逻辑。

交付：check/build 必须过，聚焦测试实跑，全量测试沙箱跑不了就写明未验证（集成复验）；提交到本分支；`git bundle create /tmp/pages-resources.bundle task/pages-admin-resources`（不要 push/scp）；写 REPORT_PAGES_RESOURCES.md（逐页对照清单、批量审计结论、窄屏取舍、测试结论、未验证项）；最后一行输出 CODEX_PAGES_RESOURCES_DONE。
