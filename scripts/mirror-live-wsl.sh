#!/bin/bash
# Mirror the live session data into a Windows-readable directory.
#
# Why this exists: the desktop console is a Windows process, and Windows SQLite
# cannot open `\\wsl.localhost\...` (ERR_SQLITE_ERROR "unable to open database
# file"). The mirror is written through SQLite itself (VACUUM INTO), so WAL
# state is folded into a single consistent file, and the console reads a local
# path instead of a UNC one.
#
# The database is only re-exported when it changed since the last export; the
# small state files are copied every run (they are what the console uses for
# liveness and for the QR window).
set -u
src=${NEOLUNA_SRC:-/home/Neoluna/NeoLuna/data/live-wsl}
dst=${NEOLUNA_MIRROR:-/mnt/c/Users/OMEN/Documents/NeoLuna/data/live-wsl-mirror}
mkdir -p "$dst"
stamp=$(stat -c %Y "$src/messages.sqlite" 2>/dev/null || echo 0)
marker="$dst/.messages-mtime"
if [ "$(cat "$marker" 2>/dev/null)" != "$stamp" ]; then
  if node - "$src/messages.sqlite" "$dst/messages.sqlite" <<'JS'
const { DatabaseSync } = require('node:sqlite');
const { rmSync } = require('node:fs');
const [src, dst] = process.argv.slice(2);
let db;
try {
  db = new DatabaseSync(src, { readOnly: true });
  rmSync(dst, { force: true });
  db.exec(`VACUUM INTO '${dst.replace(/'/g, "''")}'`);
} finally { db?.close(); }
JS
  then
    printf '%s' "$stamp" > "$marker"
  fi
fi
for f in traffic.json last-offline.json session-health.json; do
  [ -f "$src/$f" ] && cp -f "$src/$f" "$dst/$f"
done
if [ -f "$src/login-qr.png" ]; then cp -f "$src/login-qr.png" "$dst/login-qr.png"; else rm -f "$dst/login-qr.png"; fi
