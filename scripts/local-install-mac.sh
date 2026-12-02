#!/bin/sh
# Build Paseo.app from this checkout and install it to /Applications.
# Usage: scripts/local-install-mac.sh   (pull/rebase first if you want upstream)
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.nvm/versions/node/v22.21.1/bin:$PATH"

npm ci
# Signed with the Apple Development cert so macOS privacy grants (Full Disk Access) survive
# rebuilds; ad-hoc signatures change every build. No notarize. hardenedRuntime off: hardened runtime
# fails library validation on the Electron Framework at launch.
npm run build:desktop -- --mac dir --arm64 --publish never \
  -c.mac.notarize=false -c.mac.identity="${PASEO_MAC_SIGN_IDENTITY:-Eric Migicovsky (53FFXK4V9Z)}" -c.mac.hardenedRuntime=false

osascript -e 'quit app "Paseo"' 2>/dev/null || true
sleep 2
rm -rf /Applications/Paseo.app
ditto packages/desktop/release/mac-arm64/Paseo.app /Applications/Paseo.app
ln -sf /Applications/Paseo.app/Contents/Resources/bin/paseo "$HOME/.local/bin/paseo"
open /Applications/Paseo.app
