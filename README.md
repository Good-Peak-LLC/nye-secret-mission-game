# Secret Mission: NYE

A phone web app for a New Year's Eve party game. Guests join with a username, mark off the numbered missions they complete, and follow a shared leaderboard.

- `index.html`, `style.css`, `app.js`: the whole app, with no build step. GitHub Pages serves them as they are.
- `config.js`: the Supabase address and its publishable key, which is safe to share.
- `supabase/`: the database tables and functions, in the order they were applied. The host code is stored only as a hash in the database, never in this repository.

The host page is the same address with `#host` at the end.
