#!/usr/bin/env python3
"""Print recovery SQL only. Review schema and apply the runbook before using it."""
import argparse
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--verified-through", required=True, choices=["0073"])
args = parser.parse_args()
root = Path(__file__).resolve().parents[2]
stamp = "2026-12-16T00:00:00Z"
print("-- Ledger recovery marker, not the original application time:", stamp)
for migration in sorted((root / "migrations").glob("[0-9][0-9][0-9][0-9]_*.sql")):
    if migration.name[:4] > args.verified_through:
        continue
    name = "'" + migration.name.replace("'", "''") + "'"
    print(f"INSERT OR IGNORE INTO d1_migrations(name, applied_at) SELECT {name}, '{stamp}' "
          f"WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name={name});")
