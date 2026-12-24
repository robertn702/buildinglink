#!/usr/bin/env bash
# Orca workspace setup: install deps, build workspace packages (API before MCP),
# and copy/link gitignored local files from the main checkout.
set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$REPO_ROOT"
REPO_ROOT="$(pwd -P)"

export PATH="$PATH:${BUN_INSTALL:-$HOME/.bun}/bin"

echo "Setup: Installing dependencies..."
bun install --frozen-lockfile

# MCP imports the compiled API package and smoke starts the compiled server.
echo "Setup: Building workspace packages..."
bun run build

# Orca exports ORCA_ROOT_PATH; fall back to the main worktree listed first by Git.
MAIN_REPO="${ORCA_ROOT_PATH:-$(git worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')}"
if [[ -z "$MAIN_REPO" || ! -d "$MAIN_REPO" ]]; then
  echo "Setup: Main checkout unavailable; skipping worktree-specific setup."
  exit 0
fi

MAIN_REPO="$(cd "$MAIN_REPO" && pwd -P)"
if [[ "$MAIN_REPO" == "$REPO_ROOT" ]]; then
  echo "Setup: Running in main repository; skipping worktree-specific copy and links."
  exit 0
fi

copied_count=0
shopt -s nullglob
for env_file in "$MAIN_REPO"/.env "$MAIN_REPO"/.env.*; do
  [[ -f "$env_file" ]] || continue
  base="${env_file##*/}"
  [[ "$base" == ".env.example" ]] && continue
  if ! git check-ignore -q -- "$base"; then
    continue
  fi
  dest="$REPO_ROOT/$base"
  if [[ -e "$dest" || -L "$dest" ]]; then
    echo "Setup: $base already present; leaving it untouched."
    continue
  fi
  (
    umask 077
    cp "$env_file" "$dest"
  )
  chmod 600 "$dest"
  echo "Setup: Copied $base from $MAIN_REPO"
  copied_count=$((copied_count + 1))
done
shopt -u nullglob

if [[ "$copied_count" -eq 0 ]]; then
  echo "Notice: No .env files copied from $MAIN_REPO (use BUILDINGLINK_MOCK=1 or copy .env.example manually for live access)."
else
  echo "Setup: Copied $copied_count environment file(s)."
fi

SHARED_SCRATCH="$MAIN_REPO/.scratch/shared"
if [[ -d "$SHARED_SCRATCH" && ! -e "$REPO_ROOT/.scratch/shared" && ! -L "$REPO_ROOT/.scratch/shared" ]]; then
  mkdir -p "$REPO_ROOT/.scratch"
  target="$(cd "$SHARED_SCRATCH" && pwd -P)"
  ln -s "$target" "$REPO_ROOT/.scratch/shared"
  echo "Setup: Linked .scratch/shared -> $target"
fi

if [[ ! -e "$REPO_ROOT/AGENTS.local.md" && ! -L "$REPO_ROOT/AGENTS.local.md" ]]; then
  if [[ -f "$REPO_ROOT/.scratch/shared/AGENTS.local.md" ]]; then
    ln -s ".scratch/shared/AGENTS.local.md" "$REPO_ROOT/AGENTS.local.md"
    echo "Setup: Linked AGENTS.local.md -> .scratch/shared/AGENTS.local.md"
  elif [[ -f "$MAIN_REPO/AGENTS.local.md" ]]; then
    ln -s "$MAIN_REPO/AGENTS.local.md" "$REPO_ROOT/AGENTS.local.md"
    echo "Setup: Linked AGENTS.local.md -> $MAIN_REPO/AGENTS.local.md"
  fi
fi

echo "Setup: Workspace setup completed successfully."
