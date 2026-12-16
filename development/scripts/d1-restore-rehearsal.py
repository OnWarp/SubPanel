#!/usr/bin/env python3
"""Restore a SQL export into a fresh isolated SQLite database and verify it."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import time

backup_spec = importlib.util.spec_from_file_location("d1_backup", Path(__file__).with_name("d1-backup.py"))
backup = importlib.util.module_from_spec(backup_spec)
backup_spec.loader.exec_module(backup)


def counts(db):
    return {
        "tables": db.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchone()[0],
        "rows": {table: db.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0] for table in backup.KEY_TABLES},
    }


def seed_fixture(path):
    with sqlite3.connect(path) as db:
        migrations = Path(__file__).resolve().parents[2] / "migrations"
        for migration in sorted(migrations.glob("*.sql")):
            db.executescript(migration.read_text())
        db.execute("""INSERT INTO users (id,username,role,enabled,password_algorithm,password_iterations,
            password_salt,password_hash,session_version,created_at,updated_at)
            VALUES('fixture-admin','fixture-admin','admin',1,'PBKDF2-SHA-256',100000,'fixture','fixture',1,
            '2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')""")
        db.execute("""INSERT INTO sources (id,name,type,enabled,warnings,created_at,updated_at)
            VALUES('src_1','Fixture','manual',1,'[]','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')""")
        db.execute("""INSERT INTO nodes (id,protocol,display_name,server,port,credentials,extensions,
            fingerprint,source_ids,enabled,retained,sort_order,created_at,updated_at)
            VALUES('node_1','http','Fixture','fixture.example',443,'{}','{}','fixture','["src_1"]',1,0,0,
            '2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')""")
        db.execute("""INSERT INTO plan_definitions (id,name,created_at,updated_at)
            VALUES('fixture-plan','Fixture','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')""")
        db.execute("""INSERT INTO user_plans (id,user_id,plan_id,starts_at,status,source,created_at,updated_at)
            VALUES('fixture-membership','fixture-admin','fixture-plan',0,'active','admin',
            '2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')""")
        db.execute("""INSERT INTO audit_logs (id,actor_user_id,action,target_type,detail,created_at)
            VALUES('fixture','fixture-admin','fixture','system','{}','2026-01-01T00:00:00.000Z')""")
        db.commit()
        return "\n".join(db.iterdump()), counts(db)


def restore_order(source):
    """Wrangler places some INSTEAD OF triggers before the views they use."""
    statements = []
    triggers = []
    pending = ""
    for line in source.splitlines(keepends=True):
        if not pending and (not line.strip() or line.lstrip().startswith("--")):
            continue
        pending += line
        if not sqlite3.complete_statement(pending):
            continue
        if pending.lstrip().upper().startswith("CREATE TRIGGER "):
            triggers.append(pending)
        else:
            statements.append(pending)
        pending = ""
    if pending.strip():
        raise ValueError("Incomplete SQL statement at end of backup")
    return "\n".join(statements + triggers)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--sql", type=Path)
    mode.add_argument("--make-fixture", type=Path, metavar="DIRECTORY")
    parser.add_argument("--output", type=Path, required=True, help="New isolated SQLite file")
    parser.add_argument("--ordered-sql", type=Path, help="Write verified restore SQL to a new file")
    parser.add_argument("--expected-counts", type=Path, help="JSON with tables and key row counts")
    args = parser.parse_args()
    os.umask(0o077)
    if args.output.exists():
        parser.error("Output already exists")
    if args.make_fixture:
        args.make_fixture.mkdir(mode=0o700)
        sql, expected = seed_fixture(args.make_fixture / "source.sqlite")
        source = args.make_fixture / "fixture.sql"
        source.write_text(sql)
        backup.write_checksum(source)
        (args.make_fixture / "counts.json").write_text(json.dumps(expected))
    else:
        source = args.sql
        expected = json.loads(args.expected_counts.read_text()) if args.expected_counts else None
    backup.validate(source)
    expected_digest = backup.checksum_path(source).read_text().split()[0]
    if backup.digest(source) != expected_digest:
        raise ValueError("Backup checksum mismatch")
    start = time.perf_counter()
    sql = restore_order(source.read_text())
    with sqlite3.connect(args.output) as target:
        target.executescript(sql)
        if target.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")
        if target.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise ValueError("SQLite foreign key check failed")
        actual = counts(target)
    if expected is not None and actual != expected:
        raise ValueError("Restored counts differ from source")
    if args.ordered_sql:
        with args.ordered_sql.open("x") as ordered:
            ordered.write(sql)
        backup.write_checksum(args.ordered_sql)
    print(json.dumps({**actual, "counts_match": actual == expected, "sha256": expected_digest,
                      "integrity": "ok", "foreign_keys": "ok", "seconds": round(time.perf_counter() - start, 3)}))


if __name__ == "__main__":
    main()
