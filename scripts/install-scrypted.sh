#!/bin/bash
# Installs a private Node 22 under ~/homecam/node (checksum-verified) and the Scrypted server
# under ~/.scrypted. No Homebrew, no sudo. Then run scripts/install-agents.sh to start it.
set -euo pipefail
NODE_MAJOR=22
ARCH=$(uname -m); [ "$ARCH" = x86_64 ] && ARCH=x64
BASE=https://nodejs.org/dist/latest-v${NODE_MAJOR}.x
DEST="$HOME/homecam"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$DEST"

curl -fsSL "$BASE/SHASUMS256.txt" -o "$WORK/SHASUMS256.txt"
TARBALL=$(grep -o "node-v[0-9.]*-darwin-${ARCH}\.tar\.gz" "$WORK/SHASUMS256.txt" | head -1)
echo "Downloading $TARBALL"
curl -fsSL "$BASE/$TARBALL" -o "$WORK/$TARBALL"
(cd "$WORK" && grep " $TARBALL\$" SHASUMS256.txt | shasum -a 256 -c -)

rm -rf "$DEST/node"; mkdir -p "$DEST/node"
tar -xzf "$WORK/$TARBALL" -C "$DEST/node" --strip-components 1
codesign -dv "$DEST/node/bin/node" 2>&1 | grep -E "TeamIdentifier" || true
export PATH="$DEST/node/bin:$PATH"
node -v

npx -y scrypted@latest install-server
echo "Scrypted installed in ~/.scrypted. Next: bash scripts/install-agents.sh"
