#!/usr/bin/env python3
"""
Data Playground - local server
------------------------------
Serves the game pages AND keeps all data in one SQLite file (data_playground.db)
that is created automatically in this folder. Nothing to install: Python 3 only.

    python server.py            ->  http://localhost:8000
    python server.py 9000       ->  use another port

Tables
    player_info(player_id, email, department, registered_at)
    scores(score_id, player_id, game, score, tiebreak_ms, time_played_sec, started_at, finished_at, completed, updated_at)
        UNIQUE(player_id, game)  ->  one play per player per game

    groups(group_id, name, created_at)            admin-made groups of players who compete against each other
    group_members(player_id PK, group_id)         a player can belong to ONE group only

Score life-cycle (columns completed / finished_at):
    playing      completed=0, finished_at NULL   - game open, score updated every few seconds
    left early   completed=0, finished_at set    - window closed / connection lost / server restarted:
                                                   keeps the LATEST score (0 if none was ever sent)
    completed    completed=1                     - game reached its end normally
"""
import hmac, json, os, random, secrets, socket, sqlite3, sys, time, mimetypes
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse

# ----------------------------- settings you may change -----------------------------
# Admin password: fixed to Test123 (see load_admin_password below).
# The dashboard is only reachable from the organiser's own computer (localhost) unless you set
# ADMIN_FROM_NETWORK = True (or DP_ADMIN_FROM_NETWORK=1). The connection is plain HTTP, so on a shared
# Wi-Fi/hotspot anyone could sniff a password typed from another device: keep this False if you can.
ADMIN_FROM_NETWORK = os.environ.get("DP_ADMIN_FROM_NETWORK", "1") != "0"   # True = dashboard opens from localhost AND the Wi-Fi/LAN address. Set DP_ADMIN_FROM_NETWORK=0 to limit it to this computer.
ADMIN_SESSION_HOURS = 8

# Per-game limits.
#   max     highest score the game can possibly produce (anything above is rejected)
#   min_sec fixed-length games cannot honestly finish sooner than this after the attempt was reserved
#   tiebreak label of the tie-break value (smaller is better), if the game promises one
#
#   par     the score that counts as 100% of that game in the Total (if somebody beats it, the best score
#           becomes 100% instead). Raise/lower it to make totals harder/easier to max out.
#
#   Every game lasts 1 minute. +10 per correct, -3 per wrong (never below 0), +1 per second left on finishing early.
#   Data Word Hunt: 9 words            ->  max 90 + 60 = 150
#   Emoji Decoder : 15 cases to solve  ->  max 150 + 60 = 210 (cannot finish in under 9 s)
#   Treasure Hunt : a wrong answer adds a gate; at most about 40 answers  ->  max 400 + 60 = 460
GAMES = {
    "Treasure Hunt":  {"max": 460, "min_sec": 0, "par": 90,  "tiebreak": "Last correct"},
    "Data Word Hunt": {"max": 150, "min_sec": 0, "par": 110, "tiebreak": "Last find"},
    "Emoji Decoder":  {"max": 210, "min_sec": 9, "par": 180},
}
FIRST_ID, LAST_3_DIGIT, LAST_ID = 101, 999, 9999   # random IDs 101-999, then 1000-9999
HOME_PAGE = "Data_Playground_Landing_Page.html"
# ------------------------------------------------------------------------------------

ROOT = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(ROOT, "data_playground.db")
PW_FILE = os.path.join(ROOT, "admin_password.txt")

def load_admin_password():
    """Fixed admin password (change it here if you ever want a different one)."""
    return "Test123", "Admin password: Test123"

ADMIN_PASSWORD = ""
TOKENS = {}          # session token -> expiry time
FAILS = {}           # ip -> [timestamps of failed logins]

STATIC_OK = {".html", ".js", ".css", ".mp4", ".webm", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico", ".webp", ".woff2"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS player_info (
    player_id     INTEGER PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    department    TEXT NOT NULL,
    registered_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS scores (
    score_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id       INTEGER NOT NULL REFERENCES player_info(player_id),
    game            TEXT NOT NULL,
    score           INTEGER,            -- NULL while the game is still in progress / abandoned
    tiebreak_ms     INTEGER,            -- Data Word Hunt: time of the last word found (smaller wins a tie)
    time_played_sec INTEGER,
    started_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    finished_at     TEXT,
    completed       INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT,
    UNIQUE (player_id, game)
);
CREATE TABLE IF NOT EXISTS groups (
    group_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS group_members (
    player_id INTEGER PRIMARY KEY REFERENCES player_info(player_id),
    group_id  INTEGER NOT NULL REFERENCES groups(group_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS feedback (
    feedback_id  INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id    INTEGER NOT NULL,
    rating       INTEGER NOT NULL,
    emoji        TEXT NOT NULL,
    rating_label TEXT NOT NULL,
    suggestions  TEXT NOT NULL DEFAULT '',
    submitted_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
"""

def db():
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    return con

def init_db():
    con = db()
    con.execute("PRAGMA journal_mode = WAL")
    con.executescript(SCHEMA)
    cols = {r[1] for r in con.execute("PRAGMA table_info(scores)")}      # upgrade an older database in place
    if "completed" not in cols:
        con.execute("ALTER TABLE scores ADD COLUMN completed INTEGER NOT NULL DEFAULT 0")
        con.execute("UPDATE scores SET completed = 1 WHERE finished_at IS NOT NULL AND score IS NOT NULL")
    if "updated_at" not in cols:
        con.execute("ALTER TABLE scores ADD COLUMN updated_at TEXT")
    if "tiebreak_ms" not in cols:
        con.execute("ALTER TABLE scores ADD COLUMN tiebreak_ms INTEGER")
    con.commit()
    n = close_open_games(con)
    con.close()
    return n

def close_open_games(con):
    """Server (re)start: every unfinished game becomes 'left early'.
    It keeps its latest score, or 0 if it never had one. Completed scores are untouched."""
    cur = con.execute(
        "UPDATE scores SET score = COALESCE(score, 0), finished_at = COALESCE(finished_at, datetime('now','localtime')) "
        "WHERE completed = 0 AND (score IS NULL OR finished_at IS NULL)")
    con.commit()
    return cur.rowcount

STALE_SECONDS = 150    # no sign of life from a game for this long = player is gone (browser heartbeat is every 5 s)

def sweep_stale(con):
    con.execute(
        "UPDATE scores SET score = COALESCE(score, 0), finished_at = COALESCE(finished_at, datetime('now','localtime')) "
        "WHERE completed = 0 AND finished_at IS NULL "
        "AND COALESCE(updated_at, started_at) < datetime('now','localtime','-%d seconds')" % STALE_SECONDS)
    con.commit()

class Err(Exception):
    def __init__(self, status, code, msg):
        self.status, self.code, self.msg = status, code, msg

def rows(con, sql, args=()):
    return [dict(r) for r in con.execute(sql, args).fetchall()]

# ----------------------------------- API actions -----------------------------------
def api_register(b):
    email = str(b.get("email", "")).strip()
    dept = str(b.get("department", "")).strip()
    if not email or not dept:
        raise Err(400, "missing", "Please fill in your email and department.")
    if "@" not in email or "." not in email.split("@")[-1] or " " in email or len(email) > 120:
        raise Err(400, "bad_email", "Please enter a valid email address.")
    dept = dept[:80]
    con = db()
    try:
        if con.execute("SELECT 1 FROM player_info WHERE email = ?", (email,)).fetchone():
            raise Err(409, "exists", "A Player ID has already been generated for this email.")
        for _ in range(20):
            used = {r[0] for r in con.execute("SELECT player_id FROM player_info")}
            pool = [i for i in range(FIRST_ID, LAST_3_DIGIT + 1) if i not in used] \
                or [i for i in range(LAST_3_DIGIT + 1, LAST_ID + 1) if i not in used]
            if not pool:
                raise Err(507, "full", "All Player IDs are used up. Please contact the organiser.")
            pid = random.choice(pool)
            try:
                con.execute("INSERT INTO player_info(player_id, email, department) VALUES (?,?,?)", (pid, email, dept))
                con.commit()
                return {"player_id": pid}
            except sqlite3.IntegrityError:
                con.rollback()          # ID or email taken a split second ago - retry
        raise Err(500, "retry", "Could not generate an ID, please try again.")
    finally:
        con.close()

def api_feedback(b):
    try:
        pid = int(str(b.get("player_id", "")).strip())
    except ValueError:
        raise Err(400, "bad_player_id", "Please enter a valid numeric Player ID.")
    try:
        rating = int(b.get("rating"))
    except (TypeError, ValueError):
        raise Err(400, "bad_rating", "Please select one of the 5 emojis.")
    if rating < 1 or rating > 5:
        raise Err(400, "bad_rating", "Rating must be between 1 and 5.")
    emoji = str(b.get("emoji", "")).strip()[:16] or "🙂"
    rating_label = str(b.get("rating_label", "")).strip()[:30] or str(rating)
    suggestions = str(b.get("suggestions", "")).strip()[:1000]
    con = db()
    try:
        con.execute(
            "INSERT INTO feedback(player_id, rating, emoji, rating_label, suggestions) VALUES (?,?,?,?,?)",
            (pid, rating, emoji, rating_label, suggestions)
        )
        con.commit()
        return {"ok": True}
    finally:
        con.close()

def _player_and_game(b):
    game = str(b.get("game", ""))
    if game not in GAMES:
        raise Err(400, "bad_game", "Unknown game.")
    try:
        pid = int(str(b.get("player_id", "")).strip())
    except ValueError:
        raise Err(404, "no_player", "Player ID not found. Check your ID or generate one on the home page.")
    return pid, game

def api_start(b):
    """dry_run=true only checks; otherwise reserves the player's one attempt at this game."""
    pid, game = _player_and_game(b)
    con = db()
    try:
        if not con.execute("SELECT 1 FROM player_info WHERE player_id = ?", (pid,)).fetchone():
            raise Err(404, "no_player", "Player ID not found. Check your ID or generate one on the home page.")
        if con.execute("SELECT 1 FROM scores WHERE player_id = ? AND game = ?", (pid, game)).fetchone():
            raise Err(409, "already_played", "Player ID %d has already played %s. Each player can play each game only once." % (pid, game))
        if not b.get("dry_run"):
            try:
                con.execute("INSERT INTO scores(player_id, game, updated_at) VALUES (?,?,datetime('now','localtime'))", (pid, game))
                con.commit()
            except sqlite3.IntegrityError:
                raise Err(409, "already_played", "Player ID %d has already played %s. Each player can play each game only once." % (pid, game))
        return {"ok": True}
    finally:
        con.close()

def _score_ok(game, score):
    return score is not None and 0 <= score <= GAMES[game]["max"]

def _tiebreak(game, b):
    if "tiebreak" not in GAMES[game]:
        return None
    try:
        v = b.get("tiebreak_ms")
        return None if v is None else max(0, min(int(v), 600000))
    except (TypeError, ValueError):
        return None

def api_finish(b):
    pid, game = _player_and_game(b)
    try:
        score = int(b.get("score")); secs = max(0, int(b.get("time_played_sec", 0)))
    except (TypeError, ValueError):
        raise Err(400, "bad_score", "Invalid score.")
    if not _score_ok(game, score):
        raise Err(400, "bad_score", "Score rejected: it is outside the possible range for %s." % game)
    tb = _tiebreak(game, b)
    con = db()
    try:
        row = con.execute(
            "SELECT completed, CAST(strftime('%s','now','localtime') AS INTEGER) - CAST(strftime('%s', started_at) AS INTEGER) AS el "
            "FROM scores WHERE player_id = ? AND game = ?", (pid, game)).fetchone()
        if not row or row["completed"]:
            raise Err(409, "no_open_game", "No open game found for this player, so the score was not saved.")
        if GAMES[game]["min_sec"] and row["el"] < GAMES[game]["min_sec"]:
            raise Err(400, "too_fast", "Score rejected: the game cannot end this early.")
        con.execute(
            "UPDATE scores SET score = ?, tiebreak_ms = ?, time_played_sec = ?, finished_at = datetime('now','localtime'), "
            "completed = 1, updated_at = datetime('now','localtime') "
            "WHERE player_id = ? AND game = ? AND completed = 0", (score, tb, secs, pid, game))
        con.commit()
        return {"ok": True, "all_done": all_games_done(con, pid)}
    finally:
        con.close()

def all_games_done(con, pid):
    """True when this player has completed every game and has not given feedback yet."""
    done = {r[0] for r in con.execute("SELECT game FROM scores WHERE player_id = ? AND completed = 1", (pid,))}
    if not set(GAMES) <= done:
        return False
    return not con.execute("SELECT 1 FROM feedback WHERE player_id = ?", (pid,)).fetchone()

def api_progress(b):
    """Called by the game page every few seconds (and once more when the window closes, final=true).
    Stores the player's LATEST score. Never completes the game; only /api/finish does that."""
    pid, game = _player_and_game(b)
    try: secs = max(0, int(b.get("time_played_sec", 0)))
    except (TypeError, ValueError): secs = 0
    score = b.get("score")
    try: score = None if score is None else int(score)
    except (TypeError, ValueError): score = None
    if not _score_ok(game, score):
        score = None                                   # impossible value: ignore it, keep the heartbeat
    final = bool(b.get("final"))
    sets, args = ["time_played_sec = ?", "updated_at = datetime('now','localtime')"], [secs]
    if score is not None:
        sets.append("score = ?"); args.append(score)
        sets.append("tiebreak_ms = ?"); args.append(_tiebreak(game, b))
    elif final:
        sets.append("score = COALESCE(score, 0)")
    # a normal heartbeat means the player is (again) playing; final=true closes the entry as 'left early'
    sets.append("finished_at = datetime('now','localtime')" if final else "finished_at = NULL")
    con = db()
    try:
        con.execute("UPDATE scores SET " + ", ".join(sets) + " WHERE player_id = ? AND game = ? AND completed = 0",
                    args + [pid, game])
        con.commit()
        return {"ok": True}
    finally:
        con.close()

# ---------------------------------- admin ----------------------------------
def is_local(h):
    ip = h.client_address[0]
    return ip.startswith("127.") or ip == "::1" or ip == h.request.getsockname()[0]

def _check_local(h):
    if not ADMIN_FROM_NETWORK and not is_local(h):
        raise Err(403, "local_only", "The dashboard can only be opened on the organiser's computer (http://localhost:%d/dashboard.html)." % h.server.server_address[1])

def require_admin(h):
    _check_local(h)
    tok = h.headers.get("X-Admin-Token", "")
    exp = TOKENS.get(tok)
    if not exp or exp < time.time():
        TOKENS.pop(tok, None)
        raise Err(401, "bad_token", "Session expired. Please log in again.")

def api_admin_login(b, h):
    _check_local(h)
    ip, now = h.client_address[0], time.time()
    recent = [t for t in FAILS.get(ip, []) if now - t < 300]
    FAILS[ip] = recent
    if len(recent) >= 5:
        raise Err(429, "locked", "Too many wrong passwords. Wait a few minutes and try again.")
    pw = str(b.get("password", ""))
    if not hmac.compare_digest(pw.encode(), ADMIN_PASSWORD.encode()):
        recent.append(now)
        raise Err(401, "bad_password", "Incorrect password.")
    FAILS.pop(ip, None)
    for t in [t for t, e in TOKENS.items() if e < now]:
        TOKENS.pop(t, None)
    tok = secrets.token_urlsafe(24)
    TOKENS[tok] = now + ADMIN_SESSION_HOURS * 3600
    return {"token": tok}

def api_admin_data(h=None):
    con = db()
    try:
        sweep_stale(con)
        return {
            "games": list(GAMES),
            "maxima": {g: v["max"] for g, v in GAMES.items()},
            "par": {g: v["par"] for g, v in GAMES.items()},
            "tiebreak": {g: v["tiebreak"] for g, v in GAMES.items() if "tiebreak" in v},
            "players": rows(con, "SELECT player_id, email, department, registered_at FROM player_info ORDER BY registered_at DESC, player_id DESC"),
            "groups": groups_list(con),
            "scores": rows(con, "SELECT score_id, player_id, game, score, tiebreak_ms, time_played_sec, started_at, finished_at, completed FROM scores WHERE game IN (%s) ORDER BY score_id DESC" % ",".join("'%s'" % g.replace("'", "''") for g in GAMES)),   # scores of removed games stay in the file but are hidden
            "feedback": rows(con, "SELECT feedback_id, player_id, rating, emoji, rating_label, suggestions, submitted_at FROM feedback ORDER BY feedback_id DESC"),
        }
    finally:
        con.close()

def groups_list(con):
    gs = rows(con, "SELECT group_id, name, created_at FROM groups ORDER BY group_id")
    mem = {}
    for r in con.execute("SELECT group_id, player_id FROM group_members ORDER BY player_id"):
        mem.setdefault(r[0], []).append(r[1])
    for g in gs:
        g["members"] = mem.get(g["group_id"], [])
    return gs

def api_admin_group_save(b):
    """Create a group (no group_id) or replace the name/members of an existing one."""
    raw = b.get("player_ids")
    if not isinstance(raw, list):
        raise Err(400, "bad_members", "Pick the players for this group.")
    ids = []
    for v in raw:
        try: v = int(v)
        except (TypeError, ValueError): raise Err(400, "bad_members", "Invalid Player ID in the list.")
        if v not in ids: ids.append(v)
    if len(ids) < 2:
        raise Err(400, "too_few", "A group needs at least 2 players.")
    if len(ids) > 100:
        raise Err(400, "too_many", "A group can have at most 100 players.")
    name = str(b.get("name", "")).strip()[:40]
    gid = b.get("group_id")
    con = db()
    try:
        con.execute("BEGIN IMMEDIATE")
        if gid is not None:
            try: gid = int(gid)
            except (TypeError, ValueError): raise Err(400, "bad_group", "Unknown group.")
            if not con.execute("SELECT 1 FROM groups WHERE group_id = ?", (gid,)).fetchone():
                raise Err(404, "no_group", "That group no longer exists.")
        q = ",".join("?" * len(ids))
        found = {r[0] for r in con.execute("SELECT player_id FROM player_info WHERE player_id IN (%s)" % q, ids)}
        missing = [i for i in ids if i not in found]
        if missing:
            raise Err(404, "no_player", "Player ID %s not found." % missing[0])
        taken = con.execute("SELECT m.player_id, g.name FROM group_members m JOIN groups g USING(group_id) "
                            "WHERE m.player_id IN (%s) AND m.group_id IS NOT ?" % q, ids + [gid]).fetchone()
        if taken:
            raise Err(409, "in_group", "Player %d is already in \"%s\". A player can only be in one group." % (taken[0], taken[1]))
        if gid is None:
            used = {r[0] for r in con.execute("SELECT group_id FROM groups")}
            pool = [i for i in range(1000, 10000) if i not in used]
            if not pool:
                raise Err(507, "full", "All 4-digit group IDs are used up.")
            gid = random.choice(pool)                      # random 4-digit Group ID
            con.execute("INSERT INTO groups(group_id, name) VALUES (?,?)", (gid, name or "Group %d" % gid))
        elif name:
            con.execute("UPDATE groups SET name = ? WHERE group_id = ?", (name, gid))
        con.execute("DELETE FROM group_members WHERE group_id = ?", (gid,))
        con.executemany("INSERT INTO group_members(player_id, group_id) VALUES (?,?)", [(i, gid) for i in ids])
        con.commit()
        return {"group_id": gid}
    except BaseException:
        con.rollback()
        raise
    finally:
        con.close()

def api_admin_group_delete(b):
    try: gid = int(b.get("group_id"))
    except (TypeError, ValueError): raise Err(400, "bad_group", "Unknown group.")
    con = db()
    try:
        con.execute("DELETE FROM group_members WHERE group_id = ?", (gid,))
        n = con.execute("DELETE FROM groups WHERE group_id = ?", (gid,)).rowcount
        con.commit()
        return {"deleted": n}
    finally:
        con.close()

LIVE = "completed = 0 AND finished_at IS NULL"      # a game that is open right now

def api_admin_reset(b):
    """Deletes every score except games that are being played right now (that would break their save)."""
    con = db()
    try:
        sweep_stale(con)
        skipped = con.execute("SELECT COUNT(*) FROM scores WHERE " + LIVE).fetchone()[0]
        n = con.execute("DELETE FROM scores WHERE NOT (" + LIVE + ")").rowcount
        con.commit()
        return {"deleted": n, "skipped_live": skipped}
    finally:
        con.close()

def api_admin_delete_score(b):
    pid, game = _player_and_game(b)
    con = db()
    try:
        sweep_stale(con)
        if con.execute("SELECT 1 FROM scores WHERE player_id = ? AND game = ? AND " + LIVE, (pid, game)).fetchone():
            raise Err(409, "playing", "Player %d is playing %s right now. Wait until the game ends, then reset." % (pid, game))
        n = con.execute("DELETE FROM scores WHERE player_id = ? AND game = ?", (pid, game)).rowcount
        con.commit()
        return {"deleted": n}
    finally:
        con.close()

def api_admin_delete_feedback(b):
    try: fid = int(b.get("feedback_id"))
    except (TypeError, ValueError): raise Err(400, "bad_feedback", "Unknown feedback entry.")
    con = db()
    try:
        n = con.execute("DELETE FROM feedback WHERE feedback_id = ?", (fid,)).rowcount
        con.commit()
        return {"deleted": n}
    finally:
        con.close()

POST_ROUTES = {"/api/register": api_register, "/api/feedback": api_feedback,
               "/api/start": api_start, "/api/finish": api_finish, "/api/progress": api_progress}
ADMIN_POST = {"/api/admin/reset": api_admin_reset, "/api/admin/delete_score": api_admin_delete_score,
              "/api/admin/group_save": api_admin_group_save, "/api/admin/group_delete": api_admin_group_delete,
              "/api/admin/delete_feedback": api_admin_delete_feedback}

# ------------------------------------- HTTP ----------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "DataPlayground/1.1"

    def log_message(self, fmt, *a):
        if "/api/" in (self.path or ""):
            sys.stderr.write("  %s %s\n" % (self.command, self.path))

    def _json(self, status, obj):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _guard(self, fn):
        try:
            self._json(200, fn())
        except Err as e:
            self._json(e.status, {"error": e.code, "message": e.msg})
        except Exception as e:                       # never leak a stack trace to the browser
            sys.stderr.write("ERROR %r\n" % (e,))
            self._json(500, {"error": "server", "message": "Server error. Please tell the organiser."})

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            n = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(n) or b"{}") if n < 20000 else {}
            if not isinstance(body, dict): body = {}
        except Exception:
            return self._json(400, {"error": "bad_json", "message": "Bad request."})
        if path in POST_ROUTES:
            return self._guard(lambda: POST_ROUTES[path](body))
        if path == "/api/admin/login":
            return self._guard(lambda: api_admin_login(body, self))
        if path in ADMIN_POST:
            def run():
                require_admin(self); return ADMIN_POST[path](body)
            return self._guard(run)
        self._json(404, {"error": "not_found", "message": "Unknown endpoint."})

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/admin/data":
            def run():
                require_admin(self); return api_admin_data()
            return self._guard(run)
        if path.startswith("/api/"):
            return self._json(404, {"error": "not_found", "message": "Unknown endpoint."})
        if path in ("/", ""):
            path = "/" + HOME_PAGE
        from urllib.parse import unquote
        full = os.path.realpath(os.path.join(ROOT, unquote(path).lstrip("/")))
        ext = os.path.splitext(full)[1].lower()
        if not full.startswith(ROOT + os.sep) or ext not in STATIC_OK or not os.path.isfile(full):
            self.send_response(404); self.send_header("Content-Type", "text/plain"); self.end_headers()
            self.wfile.write(b"Not found"); return
        size = os.path.getsize(full)
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"): ctype += "; charset=utf-8"
        rng = self.headers.get("Range")                       # lets <video> seek
        start, end, status = 0, size - 1, 200
        if rng and rng.startswith("bytes="):
            try:
                a, _, z = rng[6:].partition("-")
                start = int(a) if a else 0
                end = min(int(z), size - 1) if z else size - 1
                status = 206
            except ValueError:
                pass
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if status == 206: self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            with open(full, "rb") as f:
                f.seek(start); left = end - start + 1
                while left > 0:
                    chunk = f.read(min(65536, left))
                    if not chunk: break
                    self.wfile.write(chunk); left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]; s.close(); return ip
    except Exception:
        return None

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    ADMIN_PASSWORD, pw_note = load_admin_password()
    closed = init_db()
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print("\n  DATA PLAYGROUND is running")
    print("  Games / landing page : http://localhost:%d/" % port)
    print("  Admin dashboard      : http://localhost:%d/dashboard.html" % port)
    ip = lan_ip()
    if ip:
        print("  Other devices (same Wi-Fi) : http://%s:%d/" % (ip, port))
        if ADMIN_FROM_NETWORK: print("  Dashboard on Wi-Fi         : http://%s:%d/dashboard.html" % (ip, port))
    print("  Database file        : %s" % DB_PATH)
    print("  Serving files from   : %s" % ROOT)
    _d = os.path.join(ROOT, "dashboard.html")
    if os.path.isfile(_d):
        print("  dashboard.html       : %s%s" % (time.strftime("%Y-%m-%d %H:%M", time.localtime(os.path.getmtime(_d))),
              "  (v2, groups)" if "v2 · groups" in open(_d, encoding="utf-8", errors="ignore").read() else "  (OLD version, replace it!)"))
    print("  %s" % pw_note)
    print("  Dashboard access     : %s" % ("any address (localhost and Wi-Fi/LAN), password required" if ADMIN_FROM_NETWORK else "this computer only (localhost)"))
    if closed: print("  Closed %d unfinished game(s) from the last run (kept latest score, or 0)" % closed)
    print("  Press Ctrl+C to stop.\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")