# SubPanel 备份恢复演练

每月一次，并在每次大迁移前加做。目标是证明所选备份可读、SHA-256 匹配、账本齐全、关键表存在并可在隔离 SQLite 恢复。通过后仍需另验服务可用性、密钥、外部状态和备份点后的写入。日常 cron、轮转和 R2 见 [hwsg 备份说明](../development/scripts/D1-BACKUP.md)。

生产资产为 OnWarp 的 `subpanel-d1`。hwsg 历史文件为 `/root/subpanel-d1-backup-*.sql`，配对文件在 SQL 路径后加 `.sha256`。最新已知例子为 `/root/subpanel-d1-backup-20261229-pre-register-0074-0083.sql`（约 945 KB），以 hwsg 实查为准。它早于补登记，可能无法通过当前账本检查。Worker secrets、KV 和对象绑定需另行保全，见 [Keys and other state](../development/scripts/D1-BACKUP.md#keys-and-other-state)。

**禁止在生产 D1 试恢复或直接覆盖生产。禁止删原库、原备份腾空间，禁止把备份或副本传到公共位置。** 演练禁用真实 Mitce 调用。以下命令从仓库根目录执行，使用 Bash 和 Python 3.11+。

## 1. 选择恢复点

有可信备份对就跳到第 2 步。仅需新导出时，由协调员批准低流量窗口，在 hwsg 确认账号和既有私密环境后执行。Wrangler 远程导出可能导致 D1 短暂不可用。优先使用已有工具，它立即生成 SHA-256 sidecar。使用独立私有目录以免轮转影响历史文件。

```bash
umask 077
dir=$(mktemp -d /root/subpanel-drill.XXXXXXXX) &&
python3 development/scripts/d1-backup.py --remote-export --directory "$dir" --wrangler ./node_modules/.bin/wrangler &&
ls -l "$dir"
```

仅在同一授权条件下手动备选，导出成功后立即生成校验文件。

```bash
(
  set -e
  umask 077
  dir=$(mktemp -d /root/subpanel-drill.XXXXXXXX)
  name="subpanel-d1-backup-$(date -u +%Y%m%dT%H%M%SZ).sql"
  ./node_modules/.bin/wrangler d1 export subpanel-d1 --remote --output "$dir/$name"
  cd "$dir"
  sha256sum "$name" > "$name.sha256"
  pwd
  ls -l
)
```

## 2. 先验校验和，再只读预检

只选可信来源。输入实查的 SQL 绝对路径，确认校验输出中的文件名就是本次目标。缺 sidecar、摘要不符或读取失败立即停止，保留证据，排查传输损坏并重新取可信文件对或换上一份。禁止现场重签可疑文件继续。

```bash
read -r -p 'SQL 绝对路径 ' sql
drill=development/scripts/backup-drill-dry-run
(cd "$(dirname "$sql")" && sha256sum -c "$(basename "$sql").sha256") &&
"$drill" "$sql" --migrations-dir migrations
```

也可批量盘点私有目录，或给多个文件参数。脚本只读文本，不执行 SQL。

```bash
"$drill" --directory "$(dirname "$sql")" --json
```

单份目标须 PASS 且所有 warning 均经复核。error 导致非零退出。`insert_rows_estimate` 只数 VALUES 元组，冲突忽略、替换、触发器或复杂表达式可能使结果偏离实际。

`d1_migrations` 要覆盖 `migrations/` 顶层所有正向 SQL，排除 down，当前止于 0083。按完整文件名逐项唯一匹配，两个 0079 分开验。缺号可能是旧快照、漏登记或导出不全，多号可能是代码落后、错库或历史改名。遇差异暂停，对照备份时间、版本、结构与[审计记录](migration-audit-0074.md)交协调员复核。不要重放旧迁移。旧工具 `d1-migration-ledger.py` 只到 0073。

## 3. 隔离恢复与对账

预检通过后，在断网、无生产凭据的隔离环境用同一份已验证文件，重新确认路径。每次新建私有 scratch 目录，绝不复用已有数据库。若有同一备份点的表数和六表行数清单，输入其 JSON 路径（`tables` 为表数，`rows` 为六表计数字典）。仅需生成供新 D1 导入的有序副本时才保留 `--ordered-sql` 参数，它将触发器排在视图后。

```bash
(
  set -e
  umask 077
  read -r -p '已验 SQL 绝对路径 ' sql
  read -r -p '同点 counts.json 路径，无则回车 ' counts
  args=()
  if [[ -n "$counts" ]]; then args=(--expected-counts "$counts"); fi
  scratch=$(mktemp -d)
  echo "$scratch"
  python3 -B development/scripts/d1-restore-rehearsal.py --sql "$sql" \
    --output "$scratch/new.sqlite" "${args[@]}" --ordered-sql "$scratch/ordered.sql"
  python3 - "$scratch/new.sqlite" <<'PY'
import sqlite3, sys
from pathlib import Path
db = sqlite3.connect(Path(sys.argv[1]).as_uri() + "?mode=ro", uri=True)
for table in ("provider_accounts", "provider_templates", "provider_pools",
              "provider_slots", "provider_jobs", "provider_node_cache", "provider_usage_snapshots"):
    print(table, db.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0])
actual = [row[0] for row in db.execute("SELECT name FROM d1_migrations ORDER BY name")]
if actual != sorted(p.name for p in Path("migrations").glob("[0-9][0-9][0-9][0-9]_*.sql")):
    raise SystemExit("ledger mismatch")
print("ledger OK", len(actual))
PY
)
```

要求 `integrity` 和 `foreign_keys` 均为 `ok`，账本 OK。核对非 SQLite 内部表总数、工具输出的 users、sources、nodes、plan_definitions、user_plans、audit_logs 六表及上面七张 provider 表。逐表与同点证据及上次演练记录比较。有清单要求 `counts_match=true`，无清单时该值为 false，需另取证人工对账。缺表、异常波动或无法解释的差异均暂停，查明前不得判通过。

## 4. 回滚决策与服务切换

演练到对账为止。事故中数据完好且有可验证的兼容修复时，优先前向修复。若数据损坏、误删或迁移写坏且前向修复不可行，总协调员汇总恢复点、预计丢失写入、停写与补偿方案，由 Roye 决定恢复和切流量。按[原说明](../development/scripts/D1-BACKUP.md#restore-rehearsal)顺序执行：

> For a service recovery, create a new D1 database, restore and verify it, preserve or restore the D1 ledger separately, reconnect the surviving KV data and object bindings or restore their snapshots, then configure the original Worker secrets before switching traffic. Keep the original backing stores through cutover verification.

新 D1 恢复后重复对账。切前逐项验登录、订阅渲染、套餐与权益读取、受控邮件和 Telegram 收发、readiness。任何失败均不切流量。切后复验以上项目及增量写入，异常时暂停写入并由 Roye 评估回切，避免丢失新写入。原库和原备份保留至切后核对完成，再按批准的保留策略处理。

## 5. 记录模板

由总协调员指定私有存放位置。只记录证据摘要，不附 SQL 内容或密钥。

| 日期 UTC | 备份文件 | SHA-256 与核验结果 | 账本止于及差异 | 表数与 13 表逐表行数、较上次变化 | 隔离恢复结果与耗时 | 执行人 | 遗留问题与负责人 |
|---|---|---|---|---|---|---|---|
| 待填 | | | | | | | |
