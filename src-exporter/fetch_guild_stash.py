"""Export the last year of PoE 2 guild stash activity to CSV (Python 3.10+)."""

import argparse
import csv
import getpass
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


ORIGIN = "https://www.pathofexile.com"
CONFIG_PATH = Path(__file__).resolve().parents[1] / "exported" / "config.json"
FETCH_DELAY_SECONDS = 0.2
HEADERS = ("Date", "Id", "League", "Account", "Action", "Stash", "Item", "X", "Y")
HTTP_TOKEN = re.compile(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+")
SESSION_TOKEN = "{POESESSID}"


class ExportError(Exception):
    pass


class GuildAccessError(ExportError):
    pass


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


def find_curl(compressed, accept_encoding):
    executable = "curl.exe" if os.name == "nt" else "curl"
    candidates = [shutil.which(executable)]
    if os.name == "nt" and (git := shutil.which("git")):
        # Windows' built-in curl may lack the decoders bundled with Git for Windows.
        candidates.append(Path(git).parent.parent / "mingw64" / "bin" / executable)
    features = {"gzip": "libz", "deflate": "libz", "br": "brotli", "zstd": "zstd"}
    encodings = {value.strip().split(";", 1)[0].strip() for value in accept_encoding.lower().split(",")}
    required = {features[encoding] for encoding in encodings & features.keys()} if compressed else set()
    for candidate in dict.fromkeys(candidates):
        if not candidate:
            continue
        try:
            version = subprocess.run(
                [candidate, "--disable", "--version"], capture_output=True, text=True, timeout=5,
            )
        except (OSError, subprocess.TimeoutExpired):
            continue
        match = re.match(r"curl (\d+)\.(\d+)", version.stdout)
        if version.returncode == 0 and match and tuple(map(int, match.groups())) >= (7, 84):
            if required <= set(version.stdout.lower().split()):
                return candidate
    raise ExportError("Install curl 7.84 or later with support for request.headers.Accept-Encoding in config.json.")


def curl_header(name, value):
    header = f"{name}: {value}" if value else f"{name};"
    return 'header = "' + header.replace("\\", "\\\\").replace('"', '\\"') + '"\n'


class GuildHistory:
    # Every request sent to Path of Exile by this process, retries included.
    requests = 0

    def __init__(self, guild, config):
        request = config.get("request") if isinstance(config, dict) else None
        if not isinstance(request, dict):
            raise ExportError("Add a request object to exported/config.json.")
        url = request.get("url")
        if not isinstance(url, str) or re.search(r"[\x00-\x20\x7f]", url):
            raise ExportError("Set request.url to the HTTPS guild history URL in config.json.")
        self.url = urlsplit(url.replace("{guild_id}", guild))
        if (
            self.url.scheme != "https" or self.url.netloc != "www.pathofexile.com"
            or self.url.path.rstrip("/") != f"/api/guild/{guild}/stash/history" or self.url.fragment
        ):
            raise ExportError("request.url must point to the configured guild's pathofexile.com history API.")
        self.method = request.get("method")
        if self.method != "GET":
            raise ExportError("Set request.method to GET in config.json.")
        self.compressed = request.get("compressed")
        if type(self.compressed) is not bool:
            raise ExportError("Set request.compressed to true or false in config.json.")
        headers = request.get("headers")
        if not isinstance(headers, dict):
            raise ExportError("Set request.headers to a JSON object in config.json.")
        header_names = set()
        self.headers = headers
        for name, value in headers.items():
            if (
                not HTTP_TOKEN.fullmatch(name) or name.lower() in header_names
                or not isinstance(value, str) or re.search(r"[\x00-\x08\x0a-\x1f\x7f]", value)
            ):
                raise ExportError("Use unique HTTP header names and single-line string values in request.headers.")
            header_names.add(name.lower())
        self.requires_session = any(
            name.lower() == "cookie" and SESSION_TOKEN in value for name, value in headers.items()
        )
        encodings = next((value for name, value in headers.items() if name.lower() == "accept-encoding"), "")
        self.curl = find_curl(self.compressed, encodings)
        self.query = [
            (name, value) for name, value in parse_qsl(self.url.query, keep_blank_values=True)
            if name not in {"from", "end", "fromid"}
        ]
        self.suppressed_headers = {"accept", "user-agent", "accept-encoding"} - header_names

    def fetch(self, parameters, *, session=None):
        if self.requires_session and not session:
            raise GuildAccessError("Supply a POESESSID for request.headers.Cookie in config.json.")
        curl_config = [f'header = "{name}:"\n' for name in sorted(self.suppressed_headers)]
        for name, value in self.headers.items():
            if self.requires_session and name.lower() == "cookie":
                value = value.replace(SESSION_TOKEN, session)
            curl_config.append(curl_header(name, value))
        request_headers = "".join(curl_config).encode("utf-8")
        query = urlencode([*self.query, *parameters.items()])
        url = urlunsplit((self.url.scheme, self.url.netloc, self.url.path, query, ""))
        # Read headers from stdin so the Cookie value stays out of the process arguments.
        command = [
            self.curl, "--disable", "--config", "-", "--silent", "--http1.1", "--globoff",
            "--max-time", "30", "--request", self.method,
            "--write-out", "\n%{http_code}\n%header{retry-after}", "--url", url,
        ]
        if self.compressed:
            command.append("--compressed")
        for attempt in range(4):
            GuildHistory.requests += 1
            try:
                response = subprocess.run(command, input=request_headers, capture_output=True)
            except OSError:
                raise ExportError("Could not start curl for the guild history request.") from None
            if response.returncode == 0:
                body, status, retry_after = response.stdout.rsplit(b"\n", 2)
                code = int(status)
                if 200 <= code < 300:
                    try:
                        return json.loads(body)
                    except (json.JSONDecodeError, UnicodeDecodeError):
                        raise ExportError("The response was not history JSON. Check your guild access and session.") from None
                if code in (401, 403) or 300 <= code < 400:
                    raise GuildAccessError(
                        "Guild history access was denied. Sign in on pathofexile.com, "
                        "confirm you can see Stash History, and refresh the cookie used by config.json."
                    ) from None
                if code not in (429, 500, 502, 503, 504) or attempt == 3:
                    raise ExportError(f"The history request returned HTTP {code}.") from None
                delay = retry_delay(retry_after.decode("ascii", errors="replace").strip(), attempt)
            else:
                if response.returncode == 61:
                    raise ExportError("curl could not decode the response. Check request.headers.Accept-Encoding.")
                if response.returncode not in (5, 6, 7, 16, 18, 28, 35, 52, 55, 56) or attempt == 3:
                    raise ExportError(f"The guild history request failed (curl exit {response.returncode}).")
                delay = retry_delay(None, attempt)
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
        try:
            config = json.loads(CONFIG_PATH.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            raise ExportError("Could not read exported/config.json.") from None
        history = GuildHistory(options.guild, config)
        session = get_session() if history.requires_session else None
        now = datetime.now(timezone.utc).replace(microsecond=0)
        since = year_ago(now)
        print(f"Requesting {since.isoformat()} to {now.isoformat()} (UTC).", flush=True)
        entries = movements(lambda parameters: history.fetch(parameters, session=session),
                            int(since.timestamp()), int(now.timestamp()))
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
