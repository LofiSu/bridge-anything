#!/usr/bin/env bash
set -euo pipefail

editor="$1"
principal="$2"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
temporary="$(mktemp -d)"
trap 'rm -rf "$temporary"' EXIT

node_bin="$(command -v node)"
cli="$repo/dist/cli.js"
config="$temporary/bridge.json"
jq -n --arg principal "$principal" '{database:"bridge.sqlite", grants:{($principal):["smoke"]}}' > "$config"
server="$(jq -cn --arg command "$node_bin" --arg cli "$cli" --arg config "$config" --arg id "$principal"   '{name:"bridge", type:"stdio", command:$command, args:[$cli,"mcp",$config,$id]}')"

"$editor" --version
"$editor" --user-data-dir "$temporary/profile" --extensions-dir "$temporary/extensions" --add-mcp "$server"
jq -e --argjson expected "$server" '.servers.bridge == ($expected | del(.name))' "$temporary/profile/User/mcp.json"
