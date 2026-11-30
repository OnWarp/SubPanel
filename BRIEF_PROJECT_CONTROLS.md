# SubPanel 全部表单控件换项目原生组件（codex@loop4）

仓库：当前目录 /data/workspace/subpanel-controls，分支 task/project-controls-codex，基线 origin/main 3364e5d。

Roye 的要求原话：「系统内有很多选单和输入框都是不符合项目风格的，重新设计，全部选单，输入框之类的都要使用项目原生组件，而不是浏览器默认组件」。截图点名的是权益计划页：试用计划是浏览器原生 select、试用天数是原生 input。这条线把全系统（用户端＋管理端）的表单控件统一换成项目组件。

## 做法

1. **先盘点**：在 src/ 全量搜索原生表单元素（`<select`、`<input`、`<textarea`，含 date/time/file/checkbox/radio 等 type），逐个列清单（文件、控件、所在页面/表单），写进报告。项目已有的共享组件先摸清（Select、Switch、Dialog、FormField 等在哪个目录、API 长什么样）。
2. **补齐共享组件**：缺的控件组件按现有组件的 API 风格与设计令牌补建（例如 Input、Textarea、Checkbox、Radio、日期输入等，以盘点结果为准）；已有的项目 Select 等直接复用，不要另起一套。只用现行配色令牌，不引入新颜色、新视觉语言；focus/disabled/error 状态与现有组件一致。
3. **逐个替换**：清单上的原生控件全部换成项目组件，行为保持不变（值、校验、提交、禁用条件、分页/搜索联动等都不许改口径）。替换后再次全量搜索验证：src/ 里不再有裸原生 select/input/textarea 渲染。例外只允许：type=hidden 的隐藏字段；文件上传这类必须以隐藏原生 input 承载、但可见 UI 是项目样式的情况——例外逐项写进报告并说明理由。
4. **顺手项**：表单若靠浏览器原生 `required` 校验气泡提示（截图里出现过「请填写此字段」气泡），改走项目已有的内联错误提示模式；没有现成模式的表单保持功能不变即可，不要为此新造校验体系。

## 注意

- 另一条线（邀请码改造＋用户/邀请拆页）正在并行改注册页与用户页，基线与你相同；你只管按当前代码换控件，不要改注册逻辑、不要动页面结构拆分，交叉处集成时处理。
- 不改业务逻辑、不改 API、不写迁移。面向用户文案最后一句末尾不加句号。

## 测试与交付

- check/build 必须过，现有测试不得回退（基线为当前 main 的全量测试数；沙箱跑不了全量 worker 测试时跑能跑的聚焦测试，未验证部分如实写进报告）。
- 若沙箱里 .git 只读导致提交失败，照旧用 /tmp 下可写克隆提交并从那里出 bundle。
- 提交到本分支；`git bundle create /tmp/project-controls.bundle task/project-controls-codex`（不要 push/scp）；写 REPORT_CONTROLS.md（盘点清单、逐项替换结果、新建/复用的组件、例外及理由、最终搜索验证结果、测试结论）。
- node_modules 是符号链接：**禁止 git add -A**，逐个文件 add。
- 最后一行输出 CODEX_CONTROLS_DONE。
