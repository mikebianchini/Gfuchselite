# Gfuchselite
app for Gina Fuchs Elite fast pitchh

## Run it locally (stays in sync with GitHub)

```bash
git clone https://github.com/mikebianchini/Gfuchselite.git   # first time only
cd Gfuchselite
./serve-local.sh            # http://localhost:8000, checks GitHub every 20 seconds
./serve-local.sh 5173       # optional: pick the port (second number = check interval in seconds)
./serve-local.sh --sync-only   # already running your own local server? Only keep the folder up to date
```

Whenever a new commit lands on `main`, the script pulls it into your folder. The app then notices
its own `index.html` changed and shows an **Update** banner (or tap **Check for updates** in the menu);
reload to see the new version. Stop with Ctrl+C. It needs `git` and `python3`, and your folder must be
on the `main` branch with no local edits to tracked files.
