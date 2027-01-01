"""Incrementally archive PoE 2 guild stash movements and rebuild the local CSV."""

import json
import msvcrt
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from fetch_guild_stash import ORIGIN, ExportError, GuildHistory, get_session, movements, write_export, year_ago


ROOT = Path(__file__).resolve().parents[1]
CSV_NAME = "guild_stash_history.csv"


class SanityError(Exception):
    pass


def load_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as error:
        raise SanityError(f"Cannot read {path.name}: {error}") from None


def event_key(entry):
    timestamp = entry["time"]
    entry_id = str(entry["id"])
    if type(timestamp) is not int or timestamp < 0 or not re.fullmatch(r"[0-9]+", entry_id):
        raise ValueError("Expected a Unix timestamp and numeric movement ID")
    return timestamp, int(entry_id)


def checkpoint(entries):
    if not entries:
        return {"last_id": None, "last_date": None, "total_raw_elements": 0}
    latest = entries[-1]
    latest_date = datetime.fromtimestamp(latest["time"], timezone.utc)
    return {
        "last_id": str(latest["id"]),
        "last_date": latest_date.isoformat(),
        "total_raw_elements": len(entries),
    }


def load_archive(config_path, raw_directory, *, rebuild_empty=False):
    config = load_json(config_path)
    if not isinstance(config, dict) or not re.fullmatch(r"[0-9]+", str(config.get("guild_id"))):
        raise SanityError("config.json needs a numeric guild_id.")
    entries = []
    ids = set()
    previous_key = None
    for path in sorted(raw_directory.glob("*.json")):
        batch = load_json(path)
        if not isinstance(batch, list) or not batch:
            raise SanityError(f"{path.name} must contain a nonempty list of movements.")
        for entry in batch:
            try:
                key = event_key(entry)
            except (KeyError, TypeError, ValueError):
                raise SanityError(f"{path.name} contains a movement with an invalid ID or timestamp.") from None
            if key[1] in ids:
                raise SanityError(f"Duplicate raw movement ID {key[1]} in {path.name}.")
            if previous_key is not None and key <= previous_key:
                raise SanityError(f"Raw movements are out of order in {path.name}.")
            previous_key = key
            ids.add(key[1])
            entries.append(entry)

    if rebuild_empty and not entries:
        return config, entries

    try:
        actual = checkpoint(entries)
    except (OSError, OverflowError, ValueError):
        raise SanityError("The newest raw movement has an invalid date.") from None
    mismatches = []
    for field, expected in actual.items():
        stored = config.get(field)
        if field not in config or type(stored) is not type(expected) or stored != expected:
            mismatches.append(f"{field} is {stored!r} in config.json, expected {expected!r} from raw data")
    if mismatches:
        raise SanityError(". ".join(mismatches) + ".")
    return config, entries


def fetch_new(history, now, entries):
    end = int(now.timestamp())
    if not entries:
        start = int(year_ago(now).timestamp())
        return sorted((entry for _, _, entry in movements(history.fetch, start, end)), key=event_key)

    last_key = event_key(entries[-1])
    if end < last_key[0]:
        raise ExportError("The system clock is earlier than the last saved movement.")
    # Include the saved second so later movements in that second are not missed.
    start = max(0, last_key[0] - 1)
    known_ids = {event_key(entry)[1] for entry in entries}
    new_entries = []
    for _, _, entry in movements(history.fetch, start, end):
        key = event_key(entry)
        if key > last_key and key[1] not in known_ids:
            new_entries.append(entry)
            known_ids.add(key[1])
    return sorted(new_entries, key=event_key)


def save_archive(config_path, raw_directory, csv_path, config, entries, new_entries):
    all_entries = entries + new_entries
    with tempfile.TemporaryDirectory(prefix=".stash-sync-", dir=csv_path.parent) as directory:
        staging = Path(directory)
        staged_csv = staging / CSV_NAME
        rows = ((entry["time"], str(entry["id"]), entry) for entry in reversed(all_entries))
        write_export(staged_csv, rows)
        if entries and not new_entries:
            staged_csv.replace(csv_path)
            return

        batch_path = None
        staged_batch = staging / "batch.json"
        if new_entries:
            newest_time, newest_id = event_key(new_entries[-1])
            batch_path = raw_directory / f"{newest_time:010d}-{newest_id:020d}.json"
            staged_batch.write_text(json.dumps(new_entries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        staged_config = staging / "config.json"
        updated = {**config, **checkpoint(all_entries)}
        staged_config.write_text(json.dumps(updated, indent=2) + "\n", encoding="utf-8")
        csv_backup = staging / "previous.csv"
        if csv_path.exists():
            shutil.copyfile(csv_path, csv_backup)

        try:
            if batch_path is not None:
                staged_batch.replace(batch_path)
            staged_csv.replace(csv_path)
            staged_config.replace(config_path)
        except (OSError, KeyboardInterrupt):
            if staged_config.exists():
                if batch_path is not None:
                    batch_path.unlink(missing_ok=True)
                if not staged_csv.exists():
                    if csv_backup.exists():
                        csv_backup.replace(csv_path)
                    else:
                        csv_path.unlink(missing_ok=True)
            raise


def sync(root, *, publish=False):
    output = root / "exported"
    raw_directory = output / "raw"
    raw_directory.mkdir(parents=True, exist_ok=True)
    config_path = output / "config.json"
    csv_path = output / CSV_NAME

    with (output / ".sync.lock").open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            raise ExportError("Another guild stash sync is already running.") from None

        config, entries = load_archive(config_path, raw_directory, rebuild_empty=True)
        if entries:
            print(f"Checked {len(entries):,} saved raw movements.")
        else:
            print("Raw archive is empty. Rebuilding from the last year.")
        print(f"Sign in: {ORIGIN}/guild/profile/{config['guild_id']}/stash-history")
        print("Firefox: F12 > Storage > Cookies. Copy POESESSID.")
        history = GuildHistory(str(config["guild_id"]), get_session())
        now = datetime.now(timezone.utc).replace(microsecond=0)
        start = config["last_date"] if entries else year_ago(now).isoformat()
        print(f"Fetching movements from {start} through {now.isoformat()}.", flush=True)
        new_entries = fetch_new(history, now, entries)
        save_archive(config_path, raw_directory, csv_path, config, entries, new_entries)
        load_archive(config_path, raw_directory)
        print(f"Saved {len(new_entries):,} new movements. CSV contains {len(entries) + len(new_entries):,} rows.")
        print(csv_path, flush=True)
        if publish:
            try:
                subprocess.run(["node", str(root / "src-exporter" / "publish.mjs")], check=True)
            except subprocess.CalledProcessError:
                raise ExportError("Local export saved. Publishing did not complete.") from None


def main():
    try:
        sync(ROOT, publish="--publish" in sys.argv[1:])
    except SanityError as error:
        print(f"SANITY CHECK FAILED: {error}", file=sys.stderr)
        print("Fix the issue, or delete exported/raw/ and rerun to fetch the last year.", file=sys.stderr)
        return 1
    except (ExportError, OSError, OverflowError, ValueError) as error:
        print(f"Sync failed: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nSync cancelled.", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
