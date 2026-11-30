# SubPanel 用户功能完善线·续跑（codex@loop4）

仓库：loop4 /data/workspace/subpanel-users，分支 task/user-features-codex。

## 背景（接上一轮）
- 上一轮 codex 基线 f885be83，只做了注册表单提示（提交 1024a54「Improve registration form guidance」，3 文件 37 行），随后进程退出、未输出 CODEX_USERS_DONE。
- 产物在 loop4 /tmp/user-features.bundle（1.21 MB，含 1024a54）；原 worktree 分支里还没有该提交。
- codex 自己写的 REPORT_USER_FEATURES.md 自认「未完成状态，不应视为最终交付」，审计要点在里面。

## 本轮第一步：先接上上一轮的成果
1. 把 /tmp/user-features.bundle 解到 worktree，确认 1024a54 在分支上（若 bundle 与 worktree 状态冲突，以 bundle 为准，冲突写进报告）。
2. 通读 REPORT_USER_FEATURES.md 与原简报 ~/workspace/subpanel-ui-upgrade-work/BRIEF_USER_FEATURES.md，把未完成清单逐项列进报告开头。

## 本轮要完成的事（原简报未完成部分）
- 邀请：管理侧生成/批量/停用/删除/复制/状态展示逐项审计并补齐缺口；注册侧把码无效、已用完、已停用的提示分清。
- 删除：**用户侧不要有注销功能**（Roye 2026-11-18 定）。账户删除只走管理员侧（软删除/回收站/永久删除，口径不变）。账户安全页不要加任何注销入口；若上一轮或审计里出现过自助注销的计划，删掉该计划。
- 更改信息：自助改密码（验旧密码）、改邮箱（走验证码）、用户名可改与否按审计结论落定并在页面说清；能改的收齐到个人资料一处。
- 布局优化：管理端用户管理三子页＋用户端「我的/账户安全」按现行设计体系优化，全用项目组件，配色与导航结构不动，移动端不挤压不横滚。
- 不改订阅/模板/分发逻辑；不造用户邀请返利；不碰 renderers；既有口径（注册三模式、邀请资格码、管理员直改邮箱、最后管理员保护）全部保留。

## 测试与交付
- 按现有测试模式补测试：邀请各错误原因、自助注销全流程、改密码/改邮箱、管理员删除与恢复、最后管理员保护。
- 沙箱禁监听 127.0.0.1 导致 npm test 起不来是已知限制：测试照写，check/build 必须过，全量测试写明「未在沙箱验证、由集成在 loop2 复验」，不要谎称已跑。
- 提交到本分支；`git bundle create /tmp/user-features.bundle task/user-features-codex`（不要 push/scp）；更新 REPORT_USER_FEATURES.md（续跑完成清单、注销选型、布局改动、测试结论、未验证项）。
- node_modules 是符号链接：**禁止 git add -A**，逐个文件 add。
- **不要中途退出**：全部清单完成或明确受阻才结束；受阻项写进报告并说明原因。最后一行输出 CODEX_USERS_DONE。
