DATA PLAYGROUND  -  how to run
===============================
1. Keep ALL files in one folder (add your "videos" folder here too).
2. Double-click start_server.bat   (Mac/Linux: ./start_server.sh  or  python3 server.py)
   Needs Python 3 only - nothing to install. The database file
   data_playground.db is created automatically in this folder.
3. Open  http://localhost:8000                  -> games / landing page
         http://localhost:8000/dashboard.html  -> player info + scores (password: Test123)
   Other devices on the same Wi-Fi use the "Other devices" address the server prints.

Don't double-click the .html files - they must be opened through the server.

Files
  server.py           small server + SQLite database
  game-common.js      shared part of every game (Player ID, rules, video, score saving, admin)
  Data_Playground_Landing_Page.html, Category_Sort.html, Data_Word_Hunt.html,
  Emoji_Decoder.html, guess_the_tech.html     the pages (game-specific code only)
  dashboard.html      HTML page showing the database

Tables (data_playground.db)
  player_info(player_id, email, department, registered_at)
  scores(score_id, player_id, game, score, time_played_sec, started_at, finished_at)

Change the admin password / Player ID range: top of server.py.
