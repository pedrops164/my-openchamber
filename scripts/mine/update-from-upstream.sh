#!/usr/bin/env bash
# Pull new official OpenChamber changes into this fork (merge, keeps your edits).
# Usage: scripts/mine/update-from-upstream.sh [--rebuild]
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -z "$(git status --porcelain)" ] || { echo "Commit or stash your changes first."; exit 1; }
git fetch upstream --tags
git checkout main
git merge upstream/main || { echo "Conflicts: resolve them, 'git commit', then 'git push origin main'."; exit 1; }
git push origin main
bun install --frozen-lockfile
[ "${1:-}" = "--rebuild" ] && exec scripts/mine/build-install.sh
echo "Merged. Run scripts/mine/build-install.sh to rebuild the desktop app."
