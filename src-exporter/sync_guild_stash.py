"""Incrementally archive PoE 2 guild stash movements and rebuild the local CSV."""

import json
import msvcrt
import os
import re
import shutil
import subprocess
import sys
import tempfile
import webbrowser
from contextlib import contextmanager
from datetime import datetime, timezone
from enum import IntEnum
from functools import partial
from pathlib import Path

from fetch_guild_stash import ORIGIN, ExportError, GuildAccessError, GuildHistory, get_session, movements, write_export, year_ago
from windows_credentials import read_credential, save_credential


ROOT = Path(__file__).resolve().parents[1]
CSV_NAME = "stash.csv"
SYNC_COUNT_PREFIX = "stash-sync-count="
SYNC_PINGS_PREFIX = "stash-sync-pings="


class ExportResult(IntEnum):
    UNCHANGED = 0
    FAILED = 1
    UPDATED = 10
    COOKIE_REQUIRED = 20
    SANITY_FAILED = 21
    CANCELLED = 130


@contextmanager
def exclusive_lock(path, busy_message):
    with path.open("a+b") as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            raise ExportError(busy_message) from None
        yield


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


def fetch_new(history, now, entries, *, session=None):
    fetch = partial(history.fetch, session=session)
    end = int(now.timestamp())
    if not entries:
        start = int(year_ago(now).timestamp())
        return sorted((entry for _, _, entry in movements(fetch, start, end)), key=event_key)

    last_key = event_key(entries[-1])
    if end < last_key[0]:
        raise ExportError("The system clock is earlier than the last saved movement.")
    # Include the saved second so later movements in that second are not missed.
    start = max(0, last_key[0] - 1)
    known_ids = {event_key(entry)[1] for entry in entries}
    new_entries = []
    for _, _, entry in movements(fetch, start, end):
        key = event_key(entry)
        if key > last_key and key[1] not in known_ids:
            new_entries.append(entry)
            known_ids.add(key[1])
    return sorted(new_entries, key=event_key)


def fetch_with_session(config, now, entries, *, unattended=False):
    guild = str(config["guild_id"])
    history = GuildHistory(guild, config)
    if not history.requires_session:
        return fetch_new(history, now, entries)

    if os.environ.get("POESESSID"):
        try:
            session = get_session()
        except ExportError as error:
            raise GuildAccessError(str(error)) from None
        return fetch_new(history, now, entries, session=session)

    target = f"PoE2 Guild Stash/{guild}"
    try:
        saved = read_credential(target)
    except (OSError, UnicodeError):
        print("Could not read the saved cookie. Paste a current one.", file=sys.stderr)
        saved = None

    if saved:
        print("Using saved POESESSID.", flush=True)
        try:
            return fetch_new(history, now, entries, session=saved)
        except GuildAccessError:
            if unattended:
                raise
            print("Saved cookie was rejected. Paste a current one.", file=sys.stderr)

    if unattended:
        raise GuildAccessError("No saved POESESSID. Run export_once.cmd and choose to remember the cookie.")

    url = f"{ORIGIN}/guild/profile/{guild}/stash-history"
    try:
        opened = webbrowser.open_new_tab(url)
    except (webbrowser.Error, OSError):
        opened = False
    if not opened:
        print(f"Guild history: {url}")
    print("Firefox: F12 > Storage > Cookies. Copy POESESSID.")
    session = get_session()
    new_entries = fetch_new(history, now, entries, session=session)
    if sys.stdin.isatty() and input("Remember this cookie in Windows Credential Manager? [y/N] ").strip().lower() in {"y", "yes"}:
        try:
            save_credential(target, session)
        except OSError:
            print("Could not save the cookie. This export can still finish.", file=sys.stderr)
    return new_entries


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


def migrate_export_files(config_path, csv_path, config):
    output = config_path.parent
    old_key = output / "dashboard-key.txt"
    old_publication = output / "publication.json"
    old_csv = output / "guild_stash_history.csv"
    migrated = {}

    if old_key.exists():
        key = old_key.read_text(encoding="utf-8").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}", key):
            raise ExportError("The legacy dashboard key is invalid.")
        migrated["dashboard_key"] = key
    if old_publication.exists():
        publication = load_json(old_publication)
        if not isinstance(publication, dict):
            raise ExportError("The legacy publication state is invalid.")
        migrated["publication"] = publication
    for name, value in migrated.items():
        if name in config and config[name] != value:
            raise ExportError(f"Legacy {name} differs from config.json. Resolve the conflict before exporting.")
    if old_csv.exists() and csv_path.exists() and old_csv.read_bytes() != csv_path.read_bytes():
        raise ExportError("The legacy CSV and stash.csv differ. Resolve the conflict before exporting.")

    if migrated.keys() - config.keys():
        config = {**config, **migrated}
        with tempfile.TemporaryDirectory(prefix=".stash-migrate-", dir=output) as directory:
            staged = Path(directory) / config_path.name
            staged.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
            staged.replace(config_path)
    if old_csv.exists():
        if csv_path.exists():
            old_csv.unlink()
        else:
            old_csv.rename(csv_path)
    old_key.unlink(missing_ok=True)
    old_publication.unlink(missing_ok=True)
    return config


def publish_dashboard(root):
    try:
        subprocess.run(["node", str(root / "src-exporter" / "publish.mjs")], check=True)
    except subprocess.CalledProcessError:
        raise ExportError("Local export saved. Publishing did not complete.") from None


def notify_discord(root):
    """Post contribution changes and thefts. It prints its own problems and never fails a sync."""
    try:
        subprocess.run(["node", str(root / "src-exporter" / "notify.mjs")], check=False)
    except OSError as error:
        print(f"Discord: no update, {error}", flush=True)


def warn_without_discord(root):
    try:
        config = load_json(root / "exported" / "config.json")
    except SanityError:
        return  # The sync explains what is wrong with the file.
    if not isinstance(config, dict):
        return
    feeds = (("Discord updates", "discord_webhook_url"), ("Discord thief updates", "discord_thieves_webhook_url"))
    missing = [f"WARNING: {name} are off. Add {key} to exported/config.json to turn them on." for name, key in feeds if not config.get(key)]
    if missing:
        print("\n".join(missing) + "\n", flush=True)


def sync(root, *, publish=False, publish_only=False, unattended=False):
    output = root / "exported"
    raw_directory = output / "raw"
    raw_directory.mkdir(parents=True, exist_ok=True)
    config_path = output / "config.json"
    csv_path = output / CSV_NAME

    with exclusive_lock(output / ".sync.lock", "Another guild stash sync is already running."):
        config, entries = load_archive(config_path, raw_directory, rebuild_empty=not publish_only)
        config = migrate_export_files(config_path, csv_path, config)
        if publish_only:
            if unattended:
                print(f"{SYNC_COUNT_PREFIX}0", flush=True)
            publish_dashboard(root)
            return 0, False
        if entries:
            print(f"Checked {len(entries):,} saved raw movements.")
        else:
            print("Raw archive is empty. Rebuilding from the last year.")
        now = datetime.now(timezone.utc).replace(microsecond=0)
        start = config["last_date"] if entries else year_ago(now).isoformat()
        print(f"Fetching movements from {start} through {now.isoformat()}.", flush=True)
        new_entries = fetch_with_session(config, now, entries, unattended=unattended)
        save_archive(config_path, raw_directory, csv_path, config, entries, new_entries)
        load_archive(config_path, raw_directory)
        if unattended:
            print(f"{SYNC_COUNT_PREFIX}{len(new_entries)}", flush=True)
        print(f"Saved {len(new_entries):,} new movements. CSV contains {len(entries) + len(new_entries):,} rows.")
        print(csv_path, flush=True)
        if publish:
            publish_dashboard(root)
            notify_discord(root)
            if unattended and not new_entries:
                previous = config.get("publication")
                return 0, load_json(config_path).get("publication") != previous
        return len(new_entries), bool(new_entries)


def main():
    options = sys.argv[1:]
    unattended = "--unattended" in options
    if not unattended:
        warn_without_discord(ROOT)
    try:
        _, updated = sync(ROOT, publish="--publish" in options, publish_only="--publish-only" in options,
                          unattended=unattended)
    except SanityError as error:
        print(f"SANITY CHECK FAILED: {error}", file=sys.stderr)
        print("Fix the issue, or delete exported/raw/ and rerun to fetch the last year.", file=sys.stderr)
        return ExportResult.SANITY_FAILED if unattended else ExportResult.FAILED
    except GuildAccessError as error:
        print(f"Cookie required: {error}", file=sys.stderr)
        return ExportResult.COOKIE_REQUIRED if unattended else ExportResult.FAILED
    except (ExportError, OSError, OverflowError, ValueError) as error:
        print(f"Sync failed: {error}", file=sys.stderr)
        return ExportResult.FAILED
    except KeyboardInterrupt:
        print("\nSync cancelled.", file=sys.stderr)
        return ExportResult.CANCELLED
    finally:
        if unattended:
            print(f"{SYNC_PINGS_PREFIX}{GuildHistory.requests}", flush=True)
    return ExportResult.UPDATED if unattended and updated else ExportResult.UNCHANGED


if __name__ == "__main__":
    raise SystemExit(main())
