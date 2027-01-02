"""Export the last year of PoE 2 guild stash activity to CSV (Python 3.10+)."""

import argparse
import csv
import getpass
import json
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


ORIGIN = "https://www.pathofexile.com"
FETCH_DELAY_SECONDS = 0.2
HEADERS = ("Date", "Id", "League", "Account", "Action", "Stash", "Item", "X", "Y")


class ExportError(Exception):
    pass


class GuildAccessError(ExportError):
    pass


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # The session cookie is for the exact Path of Exile endpoint only.
        return None


def guild_id(value):
    if re.fullmatch(r"[0-9]+", value):
        return value
    url = urlsplit(value)
    match = re.fullmatch(
        r"/(?:guild/profile/([0-9]+)/stash-history|api/guild/([0-9]+)/stash/history)/?",
        url.path,
    )
    if url.scheme == "https" and url.netloc == "www.pathofexile.com" and match:
        return match.group(1) or match.group(2)
    raise argparse.ArgumentTypeError("Use a guild ID or its pathofexile.com history URL.")


def year_ago(now):
    day = 28 if (now.month, now.day) == (2, 29) else now.day
    return now.replace(year=now.year - 1, day=day)


def retry_delay(header, attempt):
    if not header:
        return 5 * (2 ** attempt)
    if header.isdecimal():
        return int(header)
    try:
        deadline = parsedate_to_datetime(header)
        return max(0, (deadline - datetime.now(timezone.utc)).total_seconds())
    except (TypeError, ValueError, OverflowError):
        return 5 * (2 ** attempt)


class GuildHistory:
    # Every request sent to Path of Exile by this process, retries included.
    requests = 0

    def __init__(self, guild, session):
        self.url = f"{ORIGIN}/api/guild/{guild}/stash/history"
        self.headers = {
            "Accept": "application/json",
            "Cookie": f"POESESSID={session}",
            "User-Agent": "PoE2GuildStashExport/1.0",
        }
        self.opener = build_opener(NoRedirects())

    def fetch(self, parameters):
        request = Request(f"{self.url}?{urlencode(parameters)}", headers=self.headers)
        for attempt in range(4):
            GuildHistory.requests += 1
            try:
                with self.opener.open(request, timeout=30) as response:
                    return json.load(response)
            except HTTPError as error:
                code = error.code
                wait_header = error.headers.get("Retry-After")
                error.close()
                if code in (401, 403) or 300 <= code < 400:
                    raise GuildAccessError(
                        "Guild history access was denied. Sign in on pathofexile.com, "
                        "confirm you can see Stash History, and use the current POESESSID."
                    ) from None
                if code not in (429, 500, 502, 503, 504) or attempt == 3:
                    raise ExportError(f"The history request returned HTTP {code}.") from None
                delay = retry_delay(wait_header, attempt)
            except (URLError, TimeoutError):
                if attempt == 3:
                    raise ExportError("Could not connect to the Path of Exile website.") from None
                delay = retry_delay(None, attempt)
            except (json.JSONDecodeError, UnicodeDecodeError):
                raise ExportError("The response was not history JSON. Check your guild access and session.") from None
            delay = max(FETCH_DELAY_SECONDS, delay)
            print(f"Retrying in {delay:g} seconds...", file=sys.stderr, flush=True)
            time.sleep(delay)


def movements(fetch, start, end):
    parameters = {"from": end, "end": start}
    seen_ids = set()
    used_cursors = set()
    page_number = 0
    while True:
        current_cursor = parameters["from"], parameters.get("fromid")
        used_cursors.add(current_cursor)
        payload = fetch(parameters)
        if not isinstance(payload, dict) or not isinstance(payload.get("entries"), list):
            raise ExportError("The server returned an unexpected history response.")
        entries = payload["entries"]
        truncated = payload.get("truncated")
        if type(truncated) is not bool:
            raise ExportError("The server did not report whether more history was available.")
        page_number += 1
        next_cursor = None

        for entry in entries:
            try:
                entry_id = str(entry["id"])
                timestamp = int(entry["time"])
            except (KeyError, TypeError, ValueError):
                raise ExportError("A history entry is missing its ID or timestamp.") from None
            if not entry_id or entry["id"] is None:
                raise ExportError("A history entry has an empty ID.")
            next_cursor = timestamp, entry_id
            if start <= timestamp <= end and entry_id not in seen_ids:
                seen_ids.add(entry_id)
                yield timestamp, entry_id, entry

        print(f"Page {page_number}: {len(seen_ids):,} movements collected", file=sys.stderr, flush=True)
        if not truncated:
            return
        if next_cursor is None or next_cursor in used_cursors or next_cursor[0] > current_cursor[0]:
            raise ExportError("The server reported more history without moving the pagination cursor back.")
        if next_cursor[0] < start:
            return
        parameters["from"], parameters["fromid"] = next_cursor
        time.sleep(FETCH_DELAY_SECONDS)


def write_export(output, entries):
    count = 0
    earliest = None
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8-sig", newline="", dir=output.parent, delete=False
        ) as temporary:
            temp_path = Path(temporary.name)
            writer = csv.writer(temporary)
            writer.writerow(HEADERS)
            for timestamp, entry_id, entry in entries:
                account = entry.get("account")
                if isinstance(account, dict):
                    account = account.get("name")
                instant = datetime.fromtimestamp(timestamp, timezone.utc)
                writer.writerow((
                    instant.isoformat(), entry_id, entry.get("league"), account,
                    entry.get("action"), entry.get("stash"), entry.get("item"),
                    entry.get("x"), entry.get("y"),
                ))
                count += 1
                earliest = instant if earliest is None else min(earliest, instant)
        temp_path.replace(output)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
    return count, earliest


def get_session():
    session = os.environ.get("POESESSID", "")
    if not session:
        if not sys.stdin.isatty():
            raise ExportError("Run from a terminal for the hidden POESESSID prompt.")
        session = getpass.getpass("Paste your POESESSID cookie value (hidden): ")
    session = session.strip().removeprefix("POESESSID=")
    if not re.fullmatch(r"[A-Za-z0-9._~%+/-]+={0,2}", session):
        raise ExportError("Enter only the POESESSID cookie value.")
    return session


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("guild", type=guild_id, help="Guild ID or its Stash History page or request URL")
    parser.add_argument("-o", "--output", type=Path, default=Path("stash.csv"),
                        help="Destination CSV (default: stash.csv)")
    options = parser.parse_args()

    try:
        session = get_session()
        now = datetime.now(timezone.utc).replace(microsecond=0)
        since = year_ago(now)
        print(f"Requesting {since.isoformat()} to {now.isoformat()} (UTC).", flush=True)
        history = GuildHistory(options.guild, session)
        entries = movements(history.fetch, int(since.timestamp()), int(now.timestamp()))
        count, earliest = write_export(options.output, entries)
        print(f"Saved {count:,} movements to {options.output.resolve()}")
        if earliest is not None:
            print(f"Oldest movement returned: {earliest.isoformat()}")
    except (ExportError, OSError, OverflowError) as error:
        print(f"Export failed: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nExport cancelled.", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
