#!/usr/bin/env bash
# Keep a local copy of the app in sync with GitHub (and optionally serve it).
#
#   ./serve-local.sh                    # serve on http://localhost:8000, check GitHub every 20s
#   ./serve-local.sh 5173               # serve on http://localhost:5173 instead
#   ./serve-local.sh 8080 10            # custom port and check interval (seconds)
#   ./serve-local.sh --sync-only        # DON'T serve; only keep this folder up to date
#   ./serve-local.sh --sync-only 10     # ...checking every 10 seconds
#
# Use --sync-only when you already run your own local server (for example on port 5173):
# it just pulls new commits from `main`, and your server picks up the changed files.
#
# The app notices its own index.html changed and shows an "Update" banner (or tap
# "Check for updates" in the menu); reload to see it. Stop with Ctrl+C.
set -u

SYNC_ONLY=0
if [ "${1:-}" = "--sync-only" ]; then SYNC_ONLY=1; shift; fi
if [ "$SYNC_ONLY" = 1 ]; then PORT=""; INTERVAL="${1:-20}"; else PORT="${1:-8000}"; INTERVAL="${2:-20}"; fi
BRANCH="main"

cd "$(dirname "$0")" || exit 1

if [ "$SYNC_ONLY" = 0 ] && ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is needed to serve the app. Install it, or use --sync-only with your own server." >&2
  exit 1
fi

sync_loop() {
  while true; do
    sleep "$INTERVAL"
    git fetch -q origin "$BRANCH" 2>/dev/null || continue
    [ "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$BRANCH")" ] && continue
    if [ "$(git rev-parse --abbrev-ref HEAD)" != "$BRANCH" ]; then
      echo "[sync] New version on GitHub, but this folder is on a different branch. Run: git checkout $BRANCH"
      continue
    fi
    if git merge --ff-only -q "origin/$BRANCH" 2>/dev/null; then
      echo "[sync] Updated to: $(git log --oneline -1)"
    else
      echo "[sync] Couldn't update automatically (you may have local changes). Run: git status"
    fi
  done
}

git pull -q --ff-only origin "$BRANCH" 2>/dev/null && echo "[sync] Up to date: $(git log --oneline -1)"
sync_loop &
SYNC_PID=$!

if [ "$SYNC_ONLY" = 1 ]; then
  trap 'kill "$SYNC_PID" 2>/dev/null' EXIT INT TERM
  echo "Keeping this folder in sync with GitHub every ${INTERVAL}s. Your own server will pick up the changes. Ctrl+C to stop."
  wait "$SYNC_PID"
else
  python3 -m http.server "$PORT" --bind 127.0.0.1 &
  SERVER_PID=$!
  trap 'kill "$SYNC_PID" "$SERVER_PID" 2>/dev/null' EXIT INT TERM
  echo "Serving on http://localhost:$PORT  (checking GitHub every ${INTERVAL}s, Ctrl+C to stop)"
  wait "$SERVER_PID"
fi
