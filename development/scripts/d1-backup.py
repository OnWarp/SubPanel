#!/usr/bin/env python3
"""Timestamped D1 exports with checksums and optional R2 upload."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import time

KEY_TABLES = ("users", "sources", "nodes", "plan_definitions", "user_plans", "audit_logs")
DAILY = re.compile(r"subpanel-d1-daily-(\d{8}T\d{12}Z)\.sql")
WEEKLY = re.compile(r"subpanel-d1-weekly-(\d{4}-W\d{2})\.sql")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def validate(path):
    sql = path.read_text(encoding="utf-8")
    if not sql.strip():
        raise ValueError("Empty D1 export")
    for table in KEY_TABLES:
        if not re.search(rf'^\s*CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["\x60\[]?{table}["\x60\]]?\s*\(',
                         sql, re.IGNORECASE | re.MULTILINE):
            raise ValueError(f"Export lacks CREATE TABLE for {table}")


def checksum_path(path):
    return path.with_suffix(".sql.sha256")


def write_checksum(path):
    checksum_path(path).write_text(f"{digest(path)}  {path.name}\n")


def rotate(directory, pattern, keep):
    files = sorted(path for path in directory.iterdir() if pattern.fullmatch(path.name) and path.is_file()
                   and not path.is_symlink())
    for path in files[:-keep]:
        path.unlink()
        checksum_path(path).unlink(missing_ok=True)


def upload(path, endpoint, bucket, prefix):
    env = {**os.environ, "AWS_MAX_ATTEMPTS": "1", "AWS_PAGER": ""}
    for attempt in range(3):
        try:
            for file in (path, checksum_path(path)):
                subprocess.run([
                    "aws", "--endpoint-url", endpoint, "--cli-connect-timeout", "10",
                    "--cli-read-timeout", "60", "s3", "cp", str(file),
                    f"s3://{bucket}/{prefix}/{file.name}", "--only-show-errors",
                ], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=300)
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if attempt < 2:
                time.sleep(10 * 2 ** attempt)
    raise RuntimeError("R2 upload failed after 3 attempts; local backup retained")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--remote-export", action="store_true", help="Run Wrangler against configured remote D1")
    mode.add_argument("--input-sql", type=Path, help="Local SQL fixture for rehearsal")
    parser.add_argument("--wrangler", default="wrangler")
    parser.add_argument("--database", default="subpanel-d1")
    parser.add_argument("--r2", action="store_true")
    args = parser.parse_args()
    args.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if args.directory.stat().st_mode & 0o077:
        parser.error("Backup directory must be private (mode 0700)")
    os.umask(0o077)
    r2 = (
        os.getenv("SUBPANEL_R2_ENDPOINT"), os.getenv("SUBPANEL_R2_BUCKET"),
        os.getenv("SUBPANEL_R2_PREFIX", "subpanel/d1").strip("/"),
    )
    if args.r2 and (not all(r2) or not r2[0].startswith("https://")):
        parser.error("R2 requires an HTTPS SUBPANEL_R2_ENDPOINT, SUBPANEL_R2_BUCKET and nonempty prefix")
    with (args.directory / ".subpanel-d1-backup.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        now = datetime.now(timezone.utc)
        path = args.directory / f"subpanel-d1-daily-{now:%Y%m%dT%H%M%S%fZ}.sql"
        staging = path.with_suffix(".partial")
        try:
            if args.remote_export:
                subprocess.run([args.wrangler, "d1", "export", args.database, "--remote", "--skip-confirmation",
                                "--output", str(staging.resolve())], check=True, timeout=600)
            else:
                shutil.copyfile(args.input_sql, staging)
            validate(staging)
            staging.replace(path)
        finally:
            staging.unlink(missing_ok=True)
        write_checksum(path)
        if args.r2:
            upload(path, *r2)
        week = now.isocalendar()
        weekly = args.directory / f"subpanel-d1-weekly-{week.year}-W{week.week:02d}.sql"
        if not weekly.exists():
            os.link(path, weekly)
        if not checksum_path(weekly).exists():
            write_checksum(weekly)
        rotate(args.directory, DAILY, 14)
        rotate(args.directory, WEEKLY, 8)
        print(f"{path.name} sha256={digest(path)}")


if __name__ == "__main__":
    main()
