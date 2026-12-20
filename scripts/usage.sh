#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
: "${TINGYI_PRIVATE_DIR:?Set TINGYI_PRIVATE_DIR to the private directory outside this checkout}"
exec python3 - "$@" <<'PY'
import argparse
import csv
import datetime as dt
import fcntl
import os
import re
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

beijing = dt.timezone(dt.timedelta(hours=8))
parser = argparse.ArgumentParser(prog="scripts/usage.sh")
parser.add_argument("--day", type=dt.date.fromisoformat, default=dt.datetime.now(beijing).date())
parser.add_argument("--projected", default="0", metavar="MINUTES")
parser.add_argument("--record", nargs=3, metavar=("RUN_KEY", "START_ISO", "END_ISO"))
args = parser.parse_args()
try:
    args.projected = Decimal(args.projected)
except InvalidOperation:
    parser.error("Expected minutes as a number")
if not args.projected.is_finite() or args.projected < 0:
    parser.error("Projected minutes must be finite and nonnegative")
root = Path(os.environ["TINGYI_PRIVATE_DIR"]).resolve()
if not root.is_dir() or root == Path.cwd() or Path.cwd() in root.parents:
    parser.error("Choose an existing private directory outside the checkout")
start = dt.datetime.combine(args.day, dt.time(), tzinfo=beijing)
end = start + dt.timedelta(days=1)
columns = ["run_key", "started_at", "stopped_at"]

def parse(row):
    if len(row) != 3 or not re.fullmatch(r"[A-Za-z0-9_-]{1,96}", row[0]):
        raise ValueError("Expected a unique run key, start time and end time")
    times = [dt.datetime.fromisoformat(x.replace("Z", "+00:00")) for x in row[1:]]
    if not all(t.tzinfo for t in times) or times[1] <= times[0]:
        raise ValueError("Use offset-aware ISO timestamps with end after start")
    return tuple(t.astimezone(beijing) for t in times)

def usage():
    recorded = parse(args.record) if args.record else None
    runs = {}
    flags = os.O_CREAT | os.O_RDWR | os.O_APPEND | os.O_NOFOLLOW
    with os.fdopen(os.open(root / "usage.csv", flags, 0o600), "a+", newline="", encoding="utf8") as file:
        if os.fstat(file.fileno()).st_mode & 0o077:
            parser.error("usage.csv must be owner-only")
        fcntl.flock(file, fcntl.LOCK_EX)
        file.seek(0)
        data = list(csv.reader(file, strict=True))
        if data and data[0] != columns:
            parser.error("Unrecognized usage.csv header. Preserve the file and check its format.")
        for row in data[1:]:
            if not row:
                continue
            times = parse(row)
            if runs.setdefault(row[0], times) != times:
                parser.error("Duplicate key with conflicting times in usage.csv")
        if recorded:
            key = args.record[0]
            if key in runs and runs[key] != recorded:
                parser.error("Run already recorded with different times. Verify the original evidence.")
            if key not in runs:
                size = os.fstat(file.fileno()).st_size
                if size and os.pread(file.fileno(), 1, size-1) not in (b"\n", b"\r"):
                    file.write("\n")
                writer = csv.writer(file)
                if not data:
                    writer.writerow(columns)
                writer.writerow([key, *(t.isoformat() for t in recorded)])
                file.flush()
                os.fsync(file.fileno())
                runs[key] = recorded
    intervals = [(max(a, start), min(b, end)) for a, b in runs.values() if a < end and b > start]
    seconds = sum((Decimal(str((b-a).total_seconds())) for a, b in intervals), Decimal(0))
    minutes = seconds/60
    projected = minutes + args.projected
    print(f"{args.day} Asia/Shanghai | runs={len(intervals)} | minutes={minutes:.6f} | projected={projected:.6f}")
    if minutes > 180:
        print("提醒：实际累计已超过 180 分钟，仅提醒，不停止。", file=sys.stderr)
    elif projected > 180:
        print("提醒：预计累计将超过 180 分钟，请先告知 Jay，仅提醒，不停止。", file=sys.stderr)

try:
    usage()
except (ValueError, OverflowError, OSError, csv.Error, InvalidOperation):
    parser.error("Check ISO timestamps, the private directory permissions and usage.csv format")
PY
