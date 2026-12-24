#!/usr/bin/env bash
# Install or update the HTTP server for the current systemd user.
set -euo pipefail
cd "$(dirname "$0")/.."

config_root="${XDG_CONFIG_HOME:-$HOME/.config}"
config_root="${config_root%/}"
config="$config_root/buildinglink-mcp"
env_file="$config/service.env"
unit=buildinglink-mcp.service
unit_dir="$config_root/systemd/user"

# The running manager resolves %E independently of the installer's shell.
unit_paths="$(systemctl --user show --property=UnitPath --value)"
if [[ " $unit_paths " != *" $unit_dir "* ]]; then
  echo "systemd does not search $unit_dir. Match XDG_CONFIG_HOME to the user manager before installing." >&2
  exit 1
fi
node_bin="$(node -p 'process.execPath')"

install -d -m 700 "$config"
if [[ -e "$env_file" || -L "$env_file" ]]; then
  if [[ -L "$env_file" || ! -f "$env_file" || ! -O "$env_file" ]]; then
    echo "Expected a regular file owned by the current user at $env_file" >&2
    exit 1
  fi
  chmod 600 "$env_file"
else
  (
    umask 077
    set -C
    token="$(openssl rand -hex 32)"
    printf 'BUILDINGLINK_MOCK=1\nMCP_BEARER_TOKEN=%s\n' "$token" > "$env_file"
  )
  echo "Created $env_file in mock mode."
fi

bun install --frozen-lockfile
bun run --no-env-file build

# User services don't inherit the interactive shell's Node version manager.
ln -sfT "$node_bin" "$config/node"
ln -sfT "$(pwd -P)" "$config/checkout"
install -D -m 644 "deploy/$unit" "$unit_dir/$unit"
systemctl --user daemon-reload
systemctl --user enable "$unit"
systemctl --user restart "$unit"
