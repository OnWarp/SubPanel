#!/usr/bin/env python3
"""Compare the historical migration chain to the coordinator's inventory and rehearse 0071."""
import argparse
import json
import re
import sqlite3
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("inventory", type=Path)
parser.add_argument("columns", type=Path)
args = parser.parse_args()
migrations = Path(__file__).resolve().parents[2] / "migrations"
local = sqlite3.connect(":memory:")
for migration in sorted(migrations.glob("00*.sql")):
    if migration.name[:4] <= "0070":
        local.executescript(migration.read_text())
objects = local.execute("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL").fetchall()
tables = {name for kind, name, _, _ in objects if kind == "table" and not name.startswith("sqlite_")}
prod = set(args.inventory.read_text().split())
columns = json.loads(args.columns.read_text())["tables"]
missing = tables - prod
print(f"Historical migration chain: {len(tables)} tables. Live inventory: {len(prod)} tables.")
print("Repository only:", *sorted(missing))
print("Production only:", *sorted(prod - tables))
for table in sorted(tables & columns.keys()):
    expected = {row[1] for row in local.execute(f'PRAGMA table_info("{table}")')}
    actual = set(columns[table])
    if expected != actual:
        print(f"{table}: repo only {', '.join(sorted(expected - actual)) or '—'}; "
              f"backup only {', '.join(sorted(actual - expected)) or '—'}")

retired = {"user_subscription_access", "conversion_rule_version_snapshots"}
repair = (migrations / "0071_restore_missing_schema.sql").read_text()
simulated = sqlite3.connect(":memory:")
for object_type, name, owner, ddl in objects:
    if not name.startswith("sqlite_") and owner not in missing:
        simulated.execute(ddl)
simulated.execute("PRAGMA foreign_keys=ON")
for label, database in [("fully migrated", local), ("simulated missing tables", simulated)]:
    for _ in range(2):
        database.executescript(repair)
        actual = set(database.execute("SELECT type,name FROM sqlite_master WHERE sql IS NOT NULL"))
        expected = {(kind, name) for kind, name, owner, _ in objects if label == "fully migrated" or owner not in retired}
        assert actual == expected
        if label == "simulated missing tables":
            assert not ({name for kind, name in actual if kind == "table"} & retired)
        assert database.execute("PRAGMA foreign_key_check").fetchall() == []
        assert database.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert database.execute("SELECT template_id FROM subscription_template_default WHERE id=1").fetchone() == (None,)
    print(f"{label}: two passes, schema objects, singleton, integrity and foreign keys verified")
