"""Run the stash exporter with a delay that adapts to guild activity."""

import math
import msvcrt
import os
import random
import shutil
import subprocess
import sys
import time
from ctypes import windll
from datetime import datetime, timezone

from sync_guild_stash import ROOT, SYNC_COUNT_PREFIX, SYNC_PINGS_PREFIX, ExportError, ExportResult, SanityError, exclusive_lock, load_json, warn_without_discord

# Time since the last stash movement in seconds, and the minutes between syncs until then.
INTERVALS = (
    (2 * 3600, 5),
)
MAX_INTERVAL = 30
# Minutes to wait after each failed sync in a row. The last one repeats.
RETRY_INTERVALS = (5, 10, 20, 30)
GIVE_UP_SECONDS = 24 * 3600
MAX_JITTER = 0.15
SKIP_CHANCE = 0.05
LOG_NAME = "sync.log"
SET_FOREGROUND_WARNING = 0x00010030
STOP_MESSAGES = {
    ExportResult.COOKIE_REQUIRED: "The Path of Exile cookie is missing or was rejected. Run export_once.cmd and remember a fresh cookie.",
    ExportResult.SANITY_FAILED: "The stash archive failed its sanity check. See the console for what to fix, then restart.",
}


def next_interval(quiet_seconds):
    return next((minutes for age, minutes in INTERVALS if quiet_seconds < age), MAX_INTERVAL)


def quiet_time(config_path):
    """Seconds since the newest saved movement happened in the game, whenever it was found."""
    last_date = load_json(config_path)["last_date"]
    if last_date is None:
        return math.inf
    return (datetime.now(timezone.utc) - datetime.fromisoformat(last_date)).total_seconds()


def next_delay(minutes):
    delay = minutes * 60 * (1 + random.uniform(0, MAX_JITTER))
    if random.random() < SKIP_CHANCE:
        # A skipped check buys one more interval. The next one always runs.
        delay += minutes * 60 * (1 + random.uniform(0, MAX_JITTER))
    return delay


def wait_for_poll(deadline, line):
    interactive = sys.stdin.isatty()
    previous = None
    while True:
        remaining = max(0, deadline - time.monotonic())
        seconds = math.ceil(remaining)
        if line.live and seconds != previous:
            hours, tail = divmod(seconds, 3600)
            minutes, second = divmod(tail, 60)
            line.write(f"Next sync in {hours:02d}:{minutes:02d}:{second:02d} | Enter to sync now")
            previous = seconds
        if remaining == 0:
            return False
        if interactive and msvcrt.kbhit() and msvcrt.getwch() == "\r":
            return True
        tick = 0.2 if interactive else 1 if line.live else remaining
        time.sleep(min(remaining, tick))


def format_delay(seconds):
    remaining = max(0, math.ceil(seconds))
    parts = []
    for size, suffix in ((86400, "d"), (3600, "h"), (60, "m"), (1, "s")):
        value, remaining = divmod(remaining, size)
        if value:
            parts.append(f"{value}{suffix}")
    return " ".join(parts[:2]) or "0s"


def describe(count, pings):
    """What a sync found, and how many requests it sent to Path of Exile."""
    movements = "no movements" if count == 0 else f"{'?' if count is None else count} new movement{'' if count == 1 else 's'}"
    return f"{movements} ({'?' if pings is None else pings} ping{'' if pings == 1 else 's'})"


def append_log(path, text):
    try:
        with path.open("a", encoding="utf-8") as log:
            log.write(text + "\n")
    except OSError as error:
        # A log held open elsewhere must not stop the syncing.
        print(f"Could not write {path.name}: {error}", file=sys.stderr, flush=True)


class ConsoleLine:
    def __init__(self):
        self.live = sys.stdout.isatty()
        self.width = 0

    def write(self, text, *, final=False):
        if not self.live and not final:
            return
        if self.live:
            if not final:
                text = text[:max(1, shutil.get_terminal_size().columns - 1)]
            padding = " " * max(0, self.width - len(text))
            print(f"\r{text}{padding}", end="\n" if final else "", flush=True)
            self.width = 0 if final else len(text)
        else:
            print(text, flush=True)

    def clear(self):
        if self.live and self.width:
            print("\r" + " " * self.width + "\r", end="", flush=True)
            self.width = 0


def run_export(root, progress):
    lines = []
    count = None
    pings = None
    with subprocess.Popen(
        ["cmd.exe", "/d", "/c", "export_once.cmd", "--unattended"],
        cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        env={**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"},
        encoding="utf-8", errors="replace",
    ) as process:
        for raw in process.stdout:
            line = raw.rstrip()
            if line.startswith(SYNC_PINGS_PREFIX):
                value = line.removeprefix(SYNC_PINGS_PREFIX)
                if value.isdecimal():
                    pings = int(value)
                continue
            lines.append(line)
            if line.startswith(SYNC_COUNT_PREFIX):
                value = line.removeprefix(SYNC_COUNT_PREFIX)
                if value.isdecimal():
                    count = int(value)
                    progress("Checking publication", count)
            elif line.startswith("Page "):
                progress(f"Fetching {line.split(':', 1)[0].lower()}", count)
            elif line.startswith("Waiting for GitHub Pages"):
                progress("Waiting for GitHub Pages", count)
            elif line.startswith("Retrying in "):
                progress(line, count)
        result = process.wait()

    if result in (ExportResult.UNCHANGED, ExportResult.UPDATED):
        if count is not None:
            discord = " | ".join(line.strip() for line in lines if line.startswith(("Discord: ", "Discord thieves: ")))
            return result, count, pings, discord
        return ExportResult.FAILED, None, pings, "Exporter did not report its movement count."
    if result == ExportResult.CANCELLED:
        return result, count, pings, "Cancelled"

    prefixes = ("SANITY CHECK FAILED:", "Cookie required:", "Publish failed:", "Sync failed:")
    details = next((line.strip() for prefix in prefixes for line in reversed(lines) if line.startswith(prefix)),
                   lines[-1].strip() if lines else f"Exporter exited with code {result}.")
    return result, count, pings, details


def warn(message):
    windll.user32.MessageBoxW(None, message, "Guild stash export stopped", SET_FOREGROUND_WARNING)


def monitor_exports(root):
    output = root / "exported"
    output.mkdir(parents=True, exist_ok=True)
    with exclusive_lock(output / ".periodic.lock", "Periodic export is already running."):
        warn_without_discord(root)
        deadline = time.monotonic()
        manual = False
        failures = 0
        failing_since = None
        line = ConsoleLine()
        while True:
            started = datetime.now()
            mode = "Manual" if manual else "Auto"
            def update(status, count=None, pings=None, *, final=False):
                found = f"{describe(count, pings)} | " if final or count is not None else ""
                text = f"{started:%Y-%m-%d %H:%M:%S} | {found}{mode} | {status}"
                line.write(text, final=final)
                if final:
                    append_log(output / LOG_NAME, text)

            update("Checking stash")
            try:
                result, count, pings, details = run_export(root, update)
            except KeyboardInterrupt:
                update("Cancelled | Stopped", final=True)
                return 0
            except OSError as error:
                result, count, pings, details = ExportResult.FAILED, None, None, str(error)

            # Enter pressed during an in-flight export is covered by that export.
            if sys.stdin.isatty():
                while msvcrt.kbhit():
                    msvcrt.getwch()

            if result == ExportResult.FAILED:
                # Often the internet or a website being down, which passes by itself.
                failing_since = failing_since or time.monotonic()
                if time.monotonic() - failing_since < GIVE_UP_SECONDS:
                    delay = RETRY_INTERVALS[min(failures, len(RETRY_INTERVALS) - 1)] * 60
                    failures += 1
                    deadline = time.monotonic() + delay
                    update(f"{details} | Trying again in {format_delay(delay)}", count, pings, final=True)
                    try:
                        manual = wait_for_poll(deadline, line)
                    except KeyboardInterrupt:
                        line.clear()
                        return 0
                    continue

            if result not in (ExportResult.UNCHANGED, ExportResult.UPDATED):
                update(f"{details} | Stopped", count, pings, final=True)
                if result == ExportResult.CANCELLED:
                    return 0
                warn(STOP_MESSAGES.get(result, "The export failed. See the console for details, then restart."))
                return result

            updated = result == ExportResult.UPDATED
            if not manual or updated or failures:
                deadline = time.monotonic() + next_delay(next_interval(quiet_time(output / "config.json")))

            failures = 0
            failing_since = None

            status = " | ".join(filter(None, ("Published" if updated else "No changes", details)))
            remaining = format_delay(deadline - time.monotonic())
            update(f"{status} | Next sync in {remaining}", count, pings, final=True)
            try:
                manual = wait_for_poll(deadline, line)
            except KeyboardInterrupt:
                line.clear()
                return 0


def main():
    try:
        return monitor_exports(ROOT)
    except KeyboardInterrupt:
        return 0
    except (ExportError, SanityError, OSError) as error:
        print(f"Periodic export stopped. {error}", file=sys.stderr, flush=True)
        warn(str(error))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
