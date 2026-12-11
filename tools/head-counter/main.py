#!/usr/bin/env python3
"""Count public release downloads without contacting installed servers."""
import contextlib
import datetime as dt
import hmac
import json
import os
import re
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

SERVER_INSTALLER = "install-automaton.sh"
CLI_INSTALLER = "install.sh"
BUNDLE = "automaton-server.tar.gz"
API = "https://api.github.com/repos/rzvdaniel/automaton/releases"
ROOT = Path(__file__).resolve().parent
UTC = dt.timezone.utc


def asset_kind(name):
    if name == SERVER_INSTALLER:
        return "server"
    if name == CLI_INSTALLER or (isinstance(name, str) and re.fullmatch(
            r"automaton-(?:linux|osx|win)-[a-z0-9_]+(?:\.exe)?", name)):
        return "cli"
    if name == BUNDLE:
        return "bundle"
    return None


def timestamp():
    return dt.datetime.now(UTC).isoformat(timespec="microseconds")


def short_day(iso_date):
    parsed = dt.date.fromisoformat(iso_date[:10])
    return f"{parsed.day} {parsed.strftime('%b')}"


def filter_releases(rows, limit=10):
    visible = [r for r in rows if (r.get("server_installs") or 0) + (r.get("cli_installs") or 0) > 0]
    return visible if limit is None else visible[:limit]


def fetch_releases(published=None):
    releases = {}
    for page in range(1, 10001):
        request = Request(f"{API}?per_page=100&page={page}", headers={
            "User-Agent": "automaton-head-counter", "Accept": "application/vnd.github+json"})
        with urlopen(request, timeout=30) as response:
            batch = json.load(response)
        if not isinstance(batch, list):
            raise ValueError("unexpected GitHub response")
        for release in batch:
            tag = release["tag_name"]
            if not tag.startswith("server-v") or release.get("draft"):
                continue
            counts = {}
            for asset in release["assets"]:
                if asset_kind(asset["name"]):
                    count = asset["download_count"]
                    if not isinstance(count, int) or isinstance(count, bool) or count < 0:
                        raise ValueError("invalid download count")
                    counts[asset["name"]] = count
            version = tag.removeprefix("server-v")
            releases[version] = counts
            if published is not None and release.get("published_at"):
                published[version] = release["published_at"]
        if len(batch) < 100:
            return releases
    raise ValueError("too many release pages")


class App:
    def __init__(self, env=None):
        env = os.environ if env is None else env
        self.managed = bool(env.get("AUTOMATON_APP_ID", "").strip())
        self.admin_token = env.get("ADMIN_TOKEN", "").strip()
        self.token = env.get("HEAD_COUNTER_TOKEN", "").strip()
        directory = Path(env.get("AUTOMATON_APP_DATA_DIR", "data"))
        directory.mkdir(parents=True, exist_ok=True)
        self.db = directory / "counter.sqlite3"
        self.lock = threading.RLock()
        self.error = None
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS snapshots (day TEXT PRIMARY KEY, at TEXT NOT NULL, counts TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS baseline (id INTEGER PRIMARY KEY CHECK(id = 1), at TEXT NOT NULL, counts TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS snapshots_v2 (day TEXT PRIMARY KEY, at TEXT NOT NULL, counts TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS baseline_v2 (id INTEGER PRIMARY KEY CHECK(id = 1), at TEXT NOT NULL, counts TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS ours (id INTEGER PRIMARY KEY, at TEXT NOT NULL, file TEXT NOT NULL,
                                                  version TEXT NOT NULL, source TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS release_meta (version TEXT PRIMARY KEY, published_at TEXT);
            """)
        os.chmod(self.db, 0o600)

    @contextlib.contextmanager
    def connect(self):
        conn = sqlite3.connect(self.db, timeout=30)
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def token_ok(self, supplied, expected):
        value = supplied[7:] if supplied.lower().startswith("bearer ") else ""
        return len(expected) >= 16 and hmac.compare_digest(value.encode(), expected.encode())

    def may_manage(self, headers):
        if self.managed:
            return bool(headers.get("X-Automaton-Viewer-Role") and headers.get("X-Automaton-Viewer-Token"))
        return self.token_ok(headers.get("Authorization", ""), self.admin_token)

    def snapshot(self, counts, at=None, published=None):
        at = at or timestamp()
        with self.lock, self.connect() as db:
            db.execute("INSERT OR IGNORE INTO baseline_v2 VALUES (1, ?, ?)", (at, json.dumps(counts)))
            db.execute("INSERT OR REPLACE INTO snapshots_v2 VALUES (?, ?, ?)", (at[:10], at, json.dumps(counts)))
            if published:
                for version, pub_at in published.items():
                    if pub_at:
                        db.execute("INSERT OR REPLACE INTO release_meta VALUES (?, ?)", (version, pub_at))
            self.error = None

    def refresh(self):
        try:
            published = {}
            counts = fetch_releases(published)
            self.snapshot(counts, published=published)
        except Exception as error:
            with self.lock:
                self.error = f"GitHub refresh failed ({type(error).__name__})"
            print(self.error, flush=True)

    def loop(self):
        while True:
            self.refresh()
            time.sleep(3600)

    def record(self, body):
        if not isinstance(body, dict):
            raise ValueError("send a JSON object")
        file, version, source = (body.get(k) for k in ("file", "version", "source"))
        if not asset_kind(file) or not isinstance(version, str) or not isinstance(source, str):
            raise ValueError("file must be a server installer, CLI installer, server bundle, or CLI binary; version and source are required")
        version = version.strip().removeprefix("server-v").removeprefix("v")
        source = source.strip()
        if not version or len(version) > 100 or not source or len(source) > 200:
            raise ValueError("version and source must be nonempty and at most 100 and 200 characters")
        with self.lock, self.connect() as db:
            db.execute("INSERT INTO ours(at, file, version, source) VALUES (?, ?, ?, ?)",
                       (timestamp(), file, version, source))

    def summary(self):
        with self.lock, self.connect() as db:
            snapshots = db.execute("SELECT at, counts FROM snapshots_v2 ORDER BY at").fetchall()
            baseline = db.execute("SELECT at, counts FROM baseline_v2 WHERE id = 1").fetchone()
            ours = db.execute("SELECT at, file, version, source FROM ours ORDER BY id DESC").fetchall()
            meta = dict(db.execute("SELECT version, published_at FROM release_meta").fetchall())
            error = self.error
        result = {"observed_from": None, "updated_at": None, "error": error, "week_error": None, "github": [],
                  "week": None, "since_start": None, "weeks": [], "change": None, "releases_with_downloads": [],
                  "ours": [dict(zip(("at", "file", "version", "source"), row)) for row in ours[:100]]}
        if not snapshots:
            return result
        now = dt.datetime.now(UTC)
        current_monday = (now - dt.timedelta(days=now.weekday())).date()
        monday = current_monday.isoformat()
        first_at, first_raw = baseline
        latest_at, latest_raw = snapshots[-1]
        before_week = [row for row in snapshots if row[0][:10] < monday]
        week_at, week_raw = before_week[-1] if before_week else baseline
        latest = json.loads(latest_raw)
        result.update(observed_from=first_at, updated_at=latest_at)
        for version, counts in sorted(latest.items(), reverse=True):
            files = []
            for file, count in sorted(counts.items()):
                own = sum(1 for _, f, v, _ in ours if f == file and v == version)
                files.append({"file": file, "downloads": count, "ours": own, "others": max(0, count - own)})
            result["github"].append({
                "version": version, "published_at": meta.get(version), "files": files,
                "server_downloads": sum(f["downloads"] for f in files if asset_kind(f["file"]) == "server"),
                "cli_downloads": sum(f["downloads"] for f in files if asset_kind(f["file"]) == "cli"),
                "others_server": sum(f["others"] for f in files if asset_kind(f["file"]) == "server"),
                "others_cli": sum(f["others"] for f in files if asset_kind(f["file"]) == "cli")})

        def period(start_at, start_raw, end_at=None, end_raw=None, cap_ours=False):
            old_map = json.loads(start_raw)
            cur_map = json.loads(end_raw) if end_raw is not None else latest
            end_ts = end_at if end_at is not None else latest_at
            rows = []
            for version, counts in sorted(cur_map.items(), reverse=True):
                old = old_map.get(version, {})
                values = {}
                for file, count in counts.items():
                    downloaded = max(0, count - old.get(file, 0))
                    own = sum(1 for when, f, v, _ in ours
                              if start_at < when and (not cap_ours or when <= end_ts) and f == file and v == version)
                    values[file] = max(0, downloaded - own)
                rows.append({"version": version, "published_at": meta.get(version),
                             "server_installs": sum(n for f, n in values.items() if asset_kind(f) == "server"),
                             "cli_installs": sum(n for f, n in values.items() if asset_kind(f) == "cli")})
            return {"from": start_at, "to": end_ts, "server_installs": sum(r["server_installs"] for r in rows),
                    "cli_installs": sum(r["cli_installs"] for r in rows), "releases": rows}

        sunday = (current_monday - dt.timedelta(days=1)).isoformat()
        if latest_at[:10] < monday:
            result["week_error"] = "No snapshot this week."
        elif week_at[:10] < sunday:
            result["week_error"] = "No recent snapshot before this week; weekly counts are unavailable."
        else:
            result["week"] = period(week_at, week_raw)
            result["week"]["partial"] = week_at[:10] >= monday
            result["releases_with_downloads"] = filter_releases(result["week"]["releases"], limit=None)
        result["since_start"] = period(first_at, first_raw)

        weeks = []
        for offset in range(7, -1, -1):
            w_mon = current_monday - dt.timedelta(days=7 * offset)
            w_sun = w_mon + dt.timedelta(days=6)
            w_mon_s, w_sun_s = w_mon.isoformat(), w_sun.isoformat()
            prev_sun_s = (w_mon - dt.timedelta(days=1)).isoformat()
            label = "This week" if offset == 0 else short_day(w_mon_s)
            in_week = [row for row in snapshots if w_mon_s <= row[0][:10] <= w_sun_s]
            if not in_week:
                weeks.append({"week_start": w_mon_s, "label": label, "missing": True, "partial": False,
                              "server_installs": None, "cli_installs": None})
                continue
            end_at, end_raw = in_week[-1]
            before = [row for row in snapshots if row[0][:10] < w_mon_s]
            if before:
                start_at, start_raw = before[-1]
                if start_at[:10] < prev_sun_s:
                    weeks.append({"week_start": w_mon_s, "label": label, "missing": True, "partial": False,
                                  "server_installs": None, "cli_installs": None})
                    continue
                partial = False
            else:
                start_at, start_raw = baseline
                partial = True
            p = period(start_at, start_raw, end_at, end_raw, cap_ours=(offset > 0))
            weeks.append({"week_start": w_mon_s, "label": label, "missing": False, "partial": partial,
                          "server_installs": p["server_installs"], "cli_installs": p["cli_installs"]})
        result["weeks"] = weeks
        if len(weeks) >= 2 and not weeks[-1]["missing"] and not weeks[-2]["missing"]:
            result["change"] = {
                "server": weeks[-1]["server_installs"] - weeks[-2]["server_installs"],
                "cli": weeks[-1]["cli_installs"] - weeks[-2]["cli_installs"],
                "prev_server": weeks[-2]["server_installs"],
                "prev_cli": weeks[-2]["cli_installs"],
            }
        return result


def format_delta(delta):
    if delta is None:
        return ""
    if delta > 0:
        return f"▲ {delta}"
    if delta < 0:
        return f"▼ {abs(delta)}"
    return "0"


def build_home_card(summary):
    week = summary.get("week")
    change = summary.get("change")
    weeks = summary.get("weeks") or []
    present = [w for w in weeks if not w.get("missing")]
    if week is None:
        detail = summary.get("week_error") or summary.get("error") or "Waiting for the first snapshot."
        tone = "warning" if (summary.get("error") or summary.get("week_error")) else "info"
        return {"status": "Waiting for data", "detail": detail[:240], "tone": tone, "blocks": []}
    srv = week["server_installs"]
    cli = week["cli_installs"]
    status = f"{srv} server · {cli} CLI this week"
    if change is not None:
        detail = f"Server {format_delta(change['server'])}, CLI {format_delta(change['cli'])} from last week"
    else:
        detail = "No previous week to compare yet"
    tone = "warning" if summary.get("error") else "ok"
    srv_label = f"Server ({format_delta(change['server'])})" if change is not None else "Server installs"
    cli_label = f"CLI ({format_delta(change['cli'])})" if change is not None else "CLI installs"
    blocks = [{
        "type": "counters",
        "items": [
            {"label": srv_label[:40], "value": srv, "tone": "ok"},
            {"label": cli_label[:40], "value": cli, "tone": "info"},
        ],
    }]
    if len(present) >= 2:
        blocks.append({
            "type": "chart",
            "kind": "line",
            "title": "Server installs, last 8 weeks",
            "labels": [w["label"] for w in present],
            "series": [{"name": "Server installs", "tone": "info", "values": [w["server_installs"] for w in present]}],
        })
    return {"status": status[:80], "detail": detail[:240], "tone": tone, "blocks": blocks}


def make_handler(app):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def reply(self, status, data, content_type="application/json"):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def json(self, status, value):
            self.reply(status, json.dumps(value).encode())

        def guard(self, machine=False):
            ok = (app.token_ok(self.headers.get("Authorization", ""), app.token) if machine
                  else app.may_manage(self.headers))
            if not ok:
                time.sleep(0.5)
                self.json(401, {"error": "Authentication required", "mode": "signin" if app.managed and not machine else "token"})
            return ok

        def body(self):
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if size < 1 or size > 4096:
                    raise ValueError()
                return json.loads(self.rfile.read(size))
            except (ValueError, UnicodeDecodeError):
                raise ValueError("send a JSON object of at most 4096 bytes")

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == "/health":
                return self.reply(200, b"ok", "text/plain")
            if path in ("/", "/ui/app.css", "/ui/app.js", "/page.js", "/page.css"):
                filename = "index.html" if path == "/" else path[1:]
                kind = "text/html; charset=utf-8" if path == "/" else ("text/css" if path.endswith(".css") else "text/javascript")
                return self.reply(200, (ROOT / filename).read_bytes(), kind)
            if path == "/api/home-card":
                return self.json(200, build_home_card(app.summary()))
            if path in ("/summary.json", "/api/summary"):
                if self.guard(machine=path == "/summary.json"):
                    return self.json(200, app.summary())
                return
            self.json(404, {"error": "not found"})

        def do_POST(self):
            path = urlsplit(self.path).path
            if path not in ("/ours", "/api/manual"):
                return self.json(404, {"error": "not found"})
            if not self.guard(machine=path == "/ours"):
                return
            if path == "/api/manual" and self.headers.get("X-Head-Counter") != "1":
                return self.json(403, {"error": "missing X-Head-Counter header"})
            try:
                body = self.body()
                if path == "/api/manual" and isinstance(body, dict):
                    body["source"] = "manual"
                app.record(body)
            except ValueError as error:
                return self.json(400, {"error": str(error)})
            self.json(201, {"ok": True})

    return Handler


if __name__ == "__main__":
    app = App()
    threading.Thread(target=app.loop, daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("AUTOMATON_PORT", "8080"))), make_handler(app)).serve_forever()
