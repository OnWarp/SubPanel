# 新功能开发前查重

先定位既有实现，再决定扩展位置。按功能名称、旧名称和实体字段分别搜这四处。

| 检查位置 | 查什么 |
| --- | --- |
| 页面 | `src/app/router.tsx`、`src/app/navigation.ts`、`src/app/user-destinations.ts`、`src/features/`，查现有编辑入口、用户入口和书签重定向 |
| API | `worker/app.ts`、各功能路由和 service，查同实体操作、读模型和路径别名 |
| 数据 | `migrations/`、Worker 仓储、KV 模块切换，查实体表、现有键和迁移兼容层 |
| 动作 | `worker/admin/actions/catalog.ts`、`admin-tools.json` 和 `admin-action-mapping.json`，查 MCP 权限、动作及 HTTP 执行器 |

同一个实体尽量由同一仓储和业务服务读写。管理员和用户可使用职责不同的视图，设置权限、变更入口和数据所有权应保持一致。在 [功能映射](./feature-map.md) 标明唯一编辑位置、只读入口和数据源。另一设置页可显示状态并链接到编辑位置。

发现重复时，先核实已有数据、导航入口、读写调用方、权限和审计。移除兼容入口前记录替代路径和请求差异。旧书签可重定向，确有外部依赖的 API 别名复用同一 handler 和权限。数据归属、历史迁移状态或使用方未确定时，记录待决项。确认可退役的表走下一编号迁移，由协调员备份及应用。

变更功能时一起更新 [功能映射](./feature-map.md) 与相应的路线或动作夹具。新增或移除动作时运行 `node development/scripts/check-admin-actions.mjs --write-tools` 生成元数据，核对 HTTP 映射及权限用例。运行 `npm run check`、`npm test -- --no-file-parallelism` 和 `npm run build` 验证

## 当前基线

运营管理「客户端下载」`/catalog/apps` 是唯一的客户端下载系统，用户统一通过 `/apps` 获取客户端。应用与平台链接存放于 `apps` 和 `app_platforms`。主线合并提交 `2c5885f` 已纳入迁移 `0075_consolidate_downloads.sql`，删除旧 `client_apps` 表和索引。

合并去重后，注册表有 221 个管理员动作与对应的 MCP 工具，其中 read 87、write 118、high 16。管理员 HTTP 映射夹具有 225 个入口。
