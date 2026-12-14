DATA PLAYGROUND  -  how to run
===============================
1. Keep ALL files in one folder (add your "videos" folder here too).
2. Double-click start_server.bat   (Mac/Linux: ./start_server.sh  or  python3 server.py)
   If ./start_server.sh says "permission denied":  chmod +x start_server.sh   (or run: sh start_server.sh)
   Needs Python 3 only - nothing to install. The database file
   data_playground.db is created automatically in this folder.
   If something goes wrong the window now stays open so you can read the message.
3. Open  http://localhost:8000                  -> games / landing page
         http://localhost:8000/dashboard.html  -> player info, scores, downloads, resets
   Other devices on the same Wi-Fi/hotspot use the "Other devices" address the server prints
   to PLAY. The dashboard opens only on the organiser's computer (see Security below).

Don't double-click the .html files - they must be opened through the server.

Admin password
  The first time the server starts it creates a random password, saves it in admin_password.txt
  and prints it in the server window. To choose your own: edit admin_password.txt, or set the
  environment variable DP_ADMIN_PASSWORD. (The old default "Test123" no longer exists.)

Security (read this before an event)
  - The connection is plain HTTP. On a shared network a typed password can be sniffed, so the
    dashboard and all admin actions only work from the computer running the server (localhost).
    To allow it from another device anyway: set DP_ADMIN_FROM_NETWORK=1 (not recommended).
  - Admin login gives a session token (8 h) instead of re-sending the password with every request;
    5 wrong passwords lock the login for a few minutes.
  - The server rejects scores above each game's maximum possible value, and fixed-length games
    (Category Sort, Emoji Decoder) cannot be "finished" sooner than ~110 s after they started.
    Limits live at the top of server.py (GAMES). A determined player could still fake a score
    inside the allowed range - the browser is trusted for the score itself.
  - There is no "Forgot my ID" on the public page any more. The organiser looks the ID up on the
    dashboard (Player info tab, search by email).

Dashboard
  - Leaderboard: total = each COMPLETED game's score as a percentage of that game's top score
    (max 100 per game), so Word Hunt (0-9) counts as much as the games that score in the hundreds.
    Players with equal totals share a rank and medal. Left-early / live scores are shown but not counted.
  - By game: per-game ranking. Data Word Hunt ties are broken by the faster last find (stored on the server).
  - Downloads: "Scores" (sheets: Summary + All results, with status, time, tie-break, totals, rank)
    and "Players". Excel files are built with the bundled xlsx.full.min.js, so it works offline;
    if that file is missing and there is no internet, CSV files are downloaded instead.
  - Reset: a game that is being played right now cannot be reset (it would break that player's save).
    "Reset all scores" keeps games in progress.

In-game "Best on this device" tables only cover this device since the page was loaded. The official
standings are on the dashboard.

Files
  server.py           small server + SQLite database
  game-common.js      shared part of every game (Player ID, rules, video, score saving)
  xlsx.full.min.js    Excel library for the dashboard downloads (offline copy, SheetJS 0.18.5)
  Data_Playground_Landing_Page.html, Category_Sort.html, Data_Word_Hunt.html,
  Emoji_Decoder.html, guess_the_tech.html     the pages (game-specific code only)
  dashboard.html      admin page (leaderboard, scores, player info, downloads, reset)
  admin_password.txt  created on first start (keep it private)

Tables (data_playground.db; older databases are upgraded automatically)
  player_info(player_id, email, department, registered_at)
  scores(score_id, player_id, game, score, tiebreak_ms, time_played_sec, started_at, finished_at,
         completed, updated_at)

Bucket decisions used by every game: ANALYSIS = PDP, PYTHON = SQL & Data, OUTLIER = Data Science.
