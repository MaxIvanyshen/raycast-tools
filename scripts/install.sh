#!/bin/sh
# Installs into Raycast. Afterwards neither a dev server nor this folder is needed.
set -eu
cd "$(dirname "$0")/.."
npm ci

# only the dev server can register a new extension, so run it briefly; Raycast must be open
log=$(mktemp)
./node_modules/.bin/ray develop >"$log" 2>&1 &
pid=$!
sleep 25
kill "$pid" 2>/dev/null || { cat "$log" >&2; echo "ray develop stopped early" >&2; exit 1; }
wait "$pid" 2>/dev/null || true

# replace the development bundle with an optimised one
./node_modules/.bin/ray build -e dist -o "$HOME/.config/raycast/extensions/raycast-tools"
echo "Installed. Open Raycast and search for 'Move Files to Folder'."
