#!/usr/bin/env bash
# Build "My OpenChamber" (own name/id/icon) and install it to /Applications.
set -euo pipefail
cd "$(dirname "$0")/../.."
bun install --frozen-lockfile
export OPENCHAMBER_DESKTOP_CHANNEL=mine
bun run --cwd packages/electron package --dir
APP=$(ls -d packages/electron/dist/mac*/"My OpenChamber.app" | head -1)
osascript -e 'tell application "My OpenChamber" to quit' 2>/dev/null || true
rm -rf "/Applications/My OpenChamber.app"
cp -R "$APP" /Applications/
xattr -cr "/Applications/My OpenChamber.app" || true
echo "Installed /Applications/My OpenChamber.app"
