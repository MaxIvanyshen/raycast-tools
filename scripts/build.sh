#!/bin/sh
# Builds into Raycast. Preference defaults in ~/.config/raycast-tools.json apply to this
# machine only, e.g. {"server": "homelab", "homelabUrl": "http://host:11434"}
set -eu
cd "$(dirname "$0")/.."
local_defaults="$HOME/.config/raycast-tools.json"

if [ -f "$local_defaults" ]; then
  backup=$(mktemp)
  cp package.json "$backup"
  trap 'cp "$backup" package.json; rm -f "$backup"' EXIT
  node -e '
    const fs = require("fs");
    const manifest = JSON.parse(fs.readFileSync("package.json"));
    const local = JSON.parse(fs.readFileSync(process.argv[1]));
    for (const p of manifest.preferences) if (p.name in local) p.default = local[p.name];
    fs.writeFileSync("package.json", JSON.stringify(manifest, null, 2) + "\n");
  ' "$local_defaults"
fi

./node_modules/.bin/ray build -e dist -o "$HOME/.config/raycast/extensions/raycast-tools"
