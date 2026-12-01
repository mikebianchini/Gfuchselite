#!/usr/bin/env bash
# Run the app on http://localhost:8000 and keep it in sync with GitHub.
#
#   ./serve-local.sh            # port 8000, check GitHub every 20 seconds
#   ./serve-local.sh 8080 10    # custom port and check interval (seconds)
#
# Whenever a new commit lands on `main` on GitHub, this pulls it into this folder.
# The app notices its own index.html changed and shows an "Update" banner (or tap
# "Check for updates" in the menu), then reload. Stop with Ctrl+C.
set -u

PORT="${1:-8000}"
INTERVAL="${2:-20}"
BRANCH="main"

cd "$(dirname "$0")" || exit 1

if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is needed to serve the app. Install it, then run this again." >&2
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
python3 -m http.server "$PORT" --bind 127.0.0.1 &
SERVER_PID=$!
trap 'kill "$SYNC_PID" "$SERVER_PID" 2>/dev/null' EXIT INT TERM

echo "Serving on http://localhost:$PORT  (checking GitHub every ${INTERVAL}s, Ctrl+C to stop)"
wait "$SERVER_PID"
