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
    scores(score_id, player_id, game, score, time_played_sec, started_at, finished_at)
        UNIQUE(player_id, game)  ->  one play per player per game

Score life-cycle (columns completed / finished_at):
    playing      completed=0, finished_at NULL   - game open, score updated every few seconds
    left early   completed=0, finished_at set    - window closed / connection lost / server restarted:
                                                   keeps the LATEST score (0 if none was ever sent)
    completed    completed=1                     - game reached its end normally
"""
import json, os, random, socket, sqlite3, sys, mimetypes
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse

# ----------------------------- settings you may change -----------------------------
ADMIN_PASSWORD = "Test123"
GAMES = ["Category Sort", "Data Word Hunt", "Emoji Decoder", "Guess the Tech"]
FIRST_ID, LAST_3_DIGIT, LAST_ID = 101, 999, 9999   # random IDs 101-999, then 1000-9999
HOME_PAGE = "Data_Playground_Landing_Page.html"
# ------------------------------------------------------------------------------------

ROOT = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(ROOT, "data_playground.db")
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
    time_played_sec INTEGER,
    started_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    finished_at     TEXT,
    completed       INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT,
    UNIQUE (player_id, game)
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

def api_forgot(b):
    email = str(b.get("email", "")).strip()
    con = db()
    try:
        r = con.execute("SELECT player_id FROM player_info WHERE email = ?", (email,)).fetchone()
        if not r:
            raise Err(404, "not_found", "No player found for this email.")
        return {"player_id": r["player_id"]}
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

def api_finish(b):
    pid, game = _player_and_game(b)
    try:
        score = int(b.get("score")); secs = max(0, int(b.get("time_played_sec", 0)))
    except (TypeError, ValueError):
        raise Err(400, "bad_score", "Invalid score.")
    con = db()
    try:
        cur = con.execute(
            "UPDATE scores SET score = ?, time_played_sec = ?, finished_at = datetime('now','localtime'), "
            "completed = 1, updated_at = datetime('now','localtime') "
            "WHERE player_id = ? AND game = ? AND completed = 0", (score, secs, pid, game))
        con.commit()
        if cur.rowcount == 0:
            raise Err(409, "no_open_game", "No open game found for this player, so the score was not saved.")
        return {"ok": True}
    finally:
        con.close()

def api_progress(b):
    """Called by the game page every few seconds (and once more when the window closes, final=true).
    Stores the player's LATEST score. Never completes the game; only /api/finish does that."""
    pid, game = _player_and_game(b)
    try: secs = max(0, int(b.get("time_played_sec", 0)))
    except (TypeError, ValueError): secs = 0
    score = b.get("score")
    try: score = None if score is None else int(score)
    except (TypeError, ValueError): score = None
    final = bool(b.get("final"))
    sets, args = ["time_played_sec = ?", "updated_at = datetime('now','localtime')"], [secs]
    if score is not None:
        sets.append("score = ?"); args.append(score)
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

def require_admin(headers):
    if headers.get("X-Admin-Password", "") != ADMIN_PASSWORD:
        raise Err(401, "bad_password", "Incorrect password.")

def api_admin_data():
    con = db()
    try:
        sweep_stale(con)
        return {
            "games": GAMES,
            "players": rows(con, "SELECT player_id, email, department, registered_at FROM player_info ORDER BY player_id"),
            "scores": rows(con, "SELECT score_id, player_id, game, score, time_played_sec, started_at, finished_at, completed FROM scores ORDER BY score_id DESC"),
        }
    finally:
        con.close()

def api_admin_reset(b):
    con = db()
    try:
        n = con.execute("DELETE FROM scores").rowcount
        con.commit()
        return {"deleted": n}
    finally:
        con.close()

def api_admin_delete_score(b):
    pid, game = _player_and_game(b)
    con = db()
    try:
        n = con.execute("DELETE FROM scores WHERE player_id = ? AND game = ?", (pid, game)).rowcount
        con.commit()
        return {"deleted": n}
    finally:
        con.close()

POST_ROUTES = {"/api/register": api_register, "/api/forgot": api_forgot,
               "/api/start": api_start, "/api/finish": api_finish, "/api/progress": api_progress}
ADMIN_POST = {"/api/admin/reset": api_admin_reset, "/api/admin/delete_score": api_admin_delete_score}

# ------------------------------------- HTTP ----------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "DataPlayground/1.0"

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
        if path in ADMIN_POST:
            def run():
                require_admin(self.headers); return ADMIN_POST[path](body)
            return self._guard(run)
        self._json(404, {"error": "not_found", "message": "Unknown endpoint."})

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/admin/data":
            def run():
                require_admin(self.headers); return api_admin_data()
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
    closed = init_db()
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print("\n  DATA PLAYGROUND is running")
    print("  Games / landing page : http://localhost:%d/" % port)
    print("  Admin dashboard      : http://localhost:%d/dashboard.html" % port)
    ip = lan_ip()
    if ip: print("  Other devices (same Wi-Fi) : http://%s:%d/" % (ip, port))
    print("  Database file        : %s" % DB_PATH)
    if closed: print("  Closed %d unfinished game(s) from the last run (kept latest score, or 0)" % closed)
    print("  Press Ctrl+C to stop.\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")
