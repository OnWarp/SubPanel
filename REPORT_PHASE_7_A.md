# SubPanel 套餐重构第 7 阶段 A 线报告

Codex@loop4，第 2 轮。演练基准为 2026-11-28 21:25 UTC。按原样回放、清除迁移行后重建、断点续跑的校验差异和待人工确认项均为 0。现有 Worker 测试因本机沙箱阻止监听而未能启动

## 分支与交付

- 本地分支 `task/plan-refactor-phase7`，代码提交 `1af9f37c7ed9eed5e0c97ead8e644c898c91cce9`，下表与结果对应此提交。报告另行提交
- 基底 `5d366b1d20801c69cb16fd3b25154f58548eb32d`。原仓库的 `.git/FETCH_HEAD` 只读，现有 `origin/main` 指向 `66d6e940e`，远端查询因 DNS 不可用而失败。使用本机已有的指定提交，在 `/data/workspace/subpanel-integ-codex/phase7-worktree` 创建独立 checkout。原定同级目录与 `/data/home/phase7` 都只读
- 依赖复用 `subpanel-domain-v11-backend/node_modules`，逐项建符号链接，顶层保留可写目录给 TypeScript 缓存。分支留在本地

| 文件 | 大小 |
| --- | ---: |
| `scripts/plan-migration-rehearsal/run.mjs` | 8.84 KB |
| `scripts/plan-migration-rehearsal/audit.mjs` | 10.14 KB |
| `scripts/plan-migration-rehearsal/reconcile.mjs` | 8.24 KB |
| `scripts/plan-migration-rehearsal/resolvers.mjs` | 1.88 KB |
| `scripts/plan-migration-rehearsal/run.test.mjs` | 7.00 KB |
| `package.json` | 1.42 KB |
| `package-lock.json` | 159.24 KB |

## A1 审计

0033 使用稳定的 `migration:` ID 保留旧对象溯源，回填 INSERT 都有指定键的 `ON CONFLICT DO NOTHING`。它复制历史绑定的 `starts_at`、`expires_at`、`status`，包括永久有效的 NULL。月按 30 天折算用于模板默认时长和兑换码固定授予时长。历史实例有效期直接复制。0033 已出现在副本中，原样回放的写入数为 0。A2 提供独立本地演练和对账，本轮没有新增 0035 的数据依据

## A3 数据和差异

导出约 326.30 KB，SHA-256 为 `23ce2eb95f08f5fac83eea528158499297d597cd177ef3e4915f6ef197c0ee36`。文件中实数 74 个 CREATE TABLE，与协调员核对的 hwsg 文件一致。协调员生产盘点为 74 张业务表加 `_cf_KV` 和 `sqlite_sequence`，共 76 张。SQLite 本地导入自动创建 `sqlite_sequence`，因此导入后实数 75 张，检查点表在计数之后才创建。初版简报的 72 来自协调员计数误差

| 源 → 目标 | 源 / 目标 |
| --- | ---: |
| 模板 → 套餐定义 | 6 / 6 |
| 旧 plan → 套餐定义 | 1 / 1 |
| 用户绑定 → 用户套餐 | 4 / 4 |
| 聚合访问凭证 → 聚合 token | 1 / 1 |
| 兑换码 → 新兑换码 | 1 / 1 |
| 兑换回执 → 新回执 | 1 / 1 |
| 模板／旧 plan 节点组 → 套餐节点组 | 14 / 14 |

| 演练 | 第一轮写入 / 残留差异 | 第二轮写入 / 残留差异 |
| --- | ---: | ---: |
| 现状副本 | 0 / 0 | 0 / 0 |
| 内存删除 28 行回填后重建 | 28 / 0 | 0 / 0 |
| 本地 SQLite 删除 28 行回填后暂停并续跑 | 28 / 0 | 0 / 0 |

暂停时第一轮校验尚未运行，`residual` 为 null。续跑沿用第一次的写入数，跳过已提交的删除和回填。第二轮在冻结副本上执行幂等补齐和重新验证。独立逐行比较回填目标之外的 69 张表，包含历史回执表，结果完全一致。外键违规 0

| 用户或链接 | 旧 → 新状态 | 旧 → 新节点数 |
| --- | --- | ---: |
| `usr_1` 用户范围 | 无绑定、无聚合凭证 | 0 → 0 |
| `usr_2` 用户范围 | 同一用户范围 | 63 → 63 |
| `usr_2` 现有聚合链接 | 允许 → 允许 | 63 → 63 |
| `sub_2` 归档链接 | 拒绝 → 拒绝 | 0 → 0 |
| `sub_5` 归档链接 | 拒绝 → 拒绝 | 0 → 0 |
| `sub_6` 归档链接 | 拒绝 → 拒绝 | 0 → 0 |
| `sub_7` 归档链接 | 拒绝 → 拒绝 | 0 → 0 |

逐用户和逐链接按节点 ID 集合比较，集合全等。生产形态的导出已移除旧 `subscriptions` 表。四条归档链接无可服务的旧行，且均无新 alias。聚合 token 摘要存在、长度 43，密文存在，两者在内存中比对相等；作用域仍是同一用户的 aggregate，套餐实例引用为空。报告只显示存在性，不输出摘要、明文或密文值

逐绑定比较使用旧解析器限定模板和新解析器限定实例。四条历史状态、起止值、绑定归属逐字段相等。虚拟套餐范围用于验证权限，本次没有为这些范围签发链接

| `usr_2` 旧模板 ID | 状态 | 起始 ms | 到期 ms | 旧 → 新节点数 |
| --- | --- | ---: | ---: | ---: |
| `560ece94-cd7d-43b0-9a1c-dc8d747c7455` | revoked | 1795505955754 | 1798097955754 | 0 → 0 |
| `5c0b5a02-a51d-4154-b74d-0df7cff10cc9` | active | 1794411436124 | 1797102420000 | 40 → 40 |
| `9a22c67c-d761-4036-bcf1-4bfe6a3bdc80` | active | 1794510702751 | 1797102660000 | 23 → 23 |
| `e15c9f01-3705-47ed-9934-98429229d5dc` | revoked | 1788369303939 | NULL | 0 → 0 |

兑换码已用、上限均为 1 → 1，截止时间保留为 `1795851480000`，回执 1 → 1。持久化对账还核对授予模板、批次、有效期模式、开关和兑换摘要一致性，以及回执的用户、兑换时间、请求 ID 与原订阅记录出处。旧回执的名称、历史到期时间和重放校验材料仍在旧回执表，已通过全行对账确认

### 异常与人工确认

- 共享旧 token 或分享链接为 0。查重覆盖四条归档之间及归档与旧聚合之间，旧分享与绑定分享表都为空。如出现共享且权限不能等价映射，脚本阻止回填并要求保留受限兼容读取
- 无所有者订阅为 0。四条归档均关联到实际用户，导出无旧在线订阅表。归档与 9 条旧分组关联继续保留作历史，均未计入新权益。旧直接节点关联为 0
- 无法确定权限的绑定、缺组、缺直接节点、无法核定的限额或 policy、旧 alias 与新套餐 token 均为 0。七个套餐定义均有关联组，直接节点选择为 0
- 无密文或作用域不明确的聚合 token 为 0。无孤儿绑定、无法匹配的批次、重复回执请求或缺实例的绑定回执
- 过期仍标 active 的历史绑定为 0。额外测试把到期设为校验时刻，确认回填保留原时间且两个解析器都不给节点

## A2 使用

需要 Node.js 22.13 或更新版本和项目开发依赖。输入为可信本地 D1 SQL 导出。无 `--state` 时使用内存；显式 `--dry-run` 同样不生成 SQLite 文件

```sh
dump=/data/home/phase7/p7-prod-export-20261128.sql
runner=scripts/plan-migration-rehearsal/run.mjs
node "$runner" --export "$dump" --dry-run --as-of 2026-11-28T21:25:00Z
node "$runner" --export "$dump" --dry-run --reset-migration --as-of 2026-11-28T21:25:00Z

state=/data/tmp/plan-rehearsal.sqlite
node "$runner" --export "$dump" --state "$state" --reset-migration \
  --as-of 2026-11-28T21:25:00Z --stop-after-backfill
node "$runner" --export "$dump" --state "$state" --reset-migration --resume
```

持久化模式要求新路径，以 0600 创建副本。检查点核对导出与 SQL 迁移校验值、重置模式和校验时点。使用同一文件、导出和重置选项续跑。回填和检查点在一个事务中提交，失败回滚后从该阶段重试。完整校验输出包括 `counts`、`users`、`links`、`bindings`、`redemptionUsage`、`differences` 与 `manual`。未解决项或异常以非零退出。以下为续跑输出摘录

```json
{
  "stage": "verified",
  "resumedAfterBackfill": true,
  "rounds": [
    {"round": 1, "inserted": 28, "residual": 0, "manual": 0},
    {"round": 2, "inserted": 0, "residual": 0, "manual": 0}
  ],
  "differenceCount": 0,
  "manualCount": 0
}
```

## 验证及限制

- `npm run check` 通过，包含现有 lint warnings。设置可写的 `XDG_CONFIG_HOME` 给 Wrangler 日志
- `node --test --experimental-test-isolation=none scripts/plan-migration-rehearsal/run.test.mjs` 通过 6/6。覆盖真实解析器等价、暂停续跑、被中途 SQL 错误打断后回滚续跑、人工清单拦截、历史到期差异提示及过期保护、局部补齐后零写入
- `npm test -- development/tests/worker/plan development/tests/worker/unified-subscription.test.ts` 因 Cloudflare Vitest pool 监听 `127.0.0.1` 得到 `EPERM`，6 个文件均未启动。全套 Worker 测试仍需在允许本地监听的环境执行
- SQLite 调用仓库解析器和凭证查询，仅验证节点范围、凭证状态、历史字段和映射。HTTP 渲染、限流、缓存、旗标以及实时旧写入均不在本地模拟范围内。加密目录需要可用的本地密钥上下文，当前工具会失败并标出阶段。初始化失败发生在检查点建立前时，使用新的本地路径重试
- 本次使用现有导出，无生产 D1 连接、写入或权限切换。由于沙箱只读，协调员目录复制未能完成，报告位于本地分支的 checkout

## 切换与回滚建议

协调员可在切换前备份数据库、配置和必要密钥，记录版本及校验值。停止旧写入后，以冻结快照验证增量、逐链接范围、兑换历史和人工清单，解决全部异常后再切统一读写。上线后在观察期实测旧链接访问、撤销及重置，再单独审批旧表清理。共享凭证在作用域确定前维持受限兼容读取

切换前可回退应用。切换后若产生新套餐、兑换记录或凭证变更，先冻结写入并导出增量，再通过已经验证的兼容路径或逆向迁移恢复，避免用旧快照覆盖新权益
