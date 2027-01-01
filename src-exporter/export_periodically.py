"""Run the stash exporter with a delay that adapts to guild activity."""

import math
import msvcrt
import os
import random
import subprocess
import sys
import time
from ctypes import windll
from datetime import datetime

from sync_guild_stash import ROOT, SYNC_COUNT_PREFIX, ExportError, ExportResult, exclusive_lock

MIN_INTERVAL = 1
IDLE_CAPS = (
    (2 * 3600, 5),
    (24 * 3600, 30),
    (7 * 24 * 3600, 6 * 60),
)
MAX_INTERVAL = 24 * 60
MAX_JITTER = 0.15
SKIP_CHANCE = 0.05
SET_FOREGROUND_WARNING = 0x00010030
STOP_MESSAGES = {
    ExportResult.COOKIE_REQUIRED: "The Path of Exile cookie is missing or was rejected. Run export.cmd and remember a fresh cookie.",
    ExportResult.SANITY_FAILED: "The stash archive failed its sanity check. See the console for what to fix, then restart.",
}


def next_interval(minutes, updated, quiet_seconds):
    if updated:
        return MIN_INTERVAL
    cap = next((cap for age, cap in IDLE_CAPS if quiet_seconds < age), MAX_INTERVAL)
    return min(minutes * 2, cap)


def next_delay(minutes):
    delay = minutes * 60 * (1 + random.uniform(0, MAX_JITTER))
    if random.random() < SKIP_CHANCE:
        # A skipped check buys one more interval. The next one always runs.
        delay += minutes * 60 * (1 + random.uniform(0, MAX_JITTER))
    return delay


def wait_for_poll(deadline):
    interactive = sys.stdin.isatty()
    while (remaining := deadline - time.monotonic()) > 0:
        if interactive and msvcrt.kbhit() and msvcrt.getwch() == "\r":
            return True
        time.sleep(min(remaining, 0.2) if interactive else remaining)
    return False


def format_delay(seconds):
    remaining = max(0, math.ceil(seconds))
    parts = []
    for size, suffix in ((86400, "d"), (3600, "h"), (60, "m"), (1, "s")):
        value, remaining = divmod(remaining, size)
        if value:
            parts.append(f"{value}{suffix}")
    return " ".join(parts[:2]) or "0s"


def run_export(root):
    process = subprocess.run(
        ["cmd.exe", "/d", "/c", "export.cmd", "--unattended"],
        cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        env={**os.environ, "PYTHONIOENCODING": "utf-8"}, encoding="utf-8", errors="replace",
        check=False,
    )
    lines = process.stdout.splitlines()
    result = process.returncode
    if result in (ExportResult.UNCHANGED, ExportResult.UPDATED):
        for line in reversed(lines):
            if line.startswith(SYNC_COUNT_PREFIX):
                count = line.removeprefix(SYNC_COUNT_PREFIX)
                if count.isdecimal():
                    return result, int(count), ""
                break
        return ExportResult.FAILED, None, "Exporter did not report its movement count."
    if result == ExportResult.CANCELLED:
        return result, None, "Cancelled"

    prefixes = ("SANITY CHECK FAILED:", "Cookie required:", "Publish failed:", "Sync failed:")
    details = next((line.strip() for prefix in prefixes for line in reversed(lines) if line.startswith(prefix)),
                   lines[-1].strip() if lines else f"Exporter exited with code {result}.")
    return result, None, details


def warn(message):
    windll.user32.MessageBoxW(None, message, "Guild stash export stopped", SET_FOREGROUND_WARNING)


def monitor_exports(root):
    output = root / "exported"
    output.mkdir(parents=True, exist_ok=True)
    with exclusive_lock(output / ".periodic.lock", "Periodic export is already running."):
        minutes = MIN_INTERVAL
        last_change = time.monotonic()
        deadline = last_change
        manual = False
        while True:
            started = datetime.now()
            mode = "Manual" if manual else "Auto"
            prefix = f"{started:%Y-%m-%d %H:%M:%S} | {mode}"
            result, count, details = run_export(root)

            # Enter pressed during an in-flight export is covered by that export.
            if sys.stdin.isatty():
                while msvcrt.kbhit():
                    msvcrt.getwch()

            if result not in (ExportResult.UNCHANGED, ExportResult.UPDATED):
                print(f"? new movements | {prefix} | {details} | Stopped", flush=True)
                if result == ExportResult.CANCELLED:
                    return 0
                warn(STOP_MESSAGES.get(result, "The export failed. See the console for details, then restart."))
                return result

            now = time.monotonic()
            updated = result == ExportResult.UPDATED
            if updated:
                last_change = now
            if not manual or updated:
                minutes = next_interval(minutes, updated, now - last_change)
                deadline = now + next_delay(minutes)

            status = "Published" if updated else "No changes"
            remaining = format_delay(deadline - time.monotonic())
            print(f"{count} new movements | {prefix} | {status} | Next sync in {remaining}", flush=True)
            manual = wait_for_poll(deadline)


def main():
    try:
        return monitor_exports(ROOT)
    except KeyboardInterrupt:
        return 0
    except (ExportError, OSError) as error:
        print(f"Periodic export stopped. {error}", file=sys.stderr, flush=True)
        warn(str(error))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
