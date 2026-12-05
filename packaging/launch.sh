#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Desktop archives ship their own Node runtime. The Android/Termux package cannot:
# Node comes from Termux's package manager, so fall back to PATH there.
NODE=./runtime/node
[ -x "$NODE" ] || NODE=node
if [ "$#" -eq 0 ]; then exec "$NODE" scripts/doctor.js; fi
exec "$NODE" src/cli.js "$@"
