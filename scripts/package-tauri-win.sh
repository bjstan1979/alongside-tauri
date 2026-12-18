#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"

VERSION="$(node -p "require('$ROOT/package.json').version")"
STAGE="$ROOT/desktop-dist-tauri/stage"
OUT_DIR="$ROOT/desktop-dist-tauri"
OUT_EXE="$OUT_DIR/alongside-tauri Setup ${VERSION}.exe"

echo "=== [1/3] Staging Tauri 2 Windows bundle ==="
rm -rf "$STAGE"
mkdir -p "$STAGE/server" "$STAGE/node"

cp "$ROOT/src-tauri/target/x86_64-pc-windows-msvc/release/alongside.exe" "$STAGE/alongside.exe"
cp "$ROOT/src-tauri/resources/node/node.exe" "$STAGE/node/node.exe"

# Copy server files (exact same filter as electron-builder.yml extraResources)
for f in "$ROOT"/alongside-*.js "$ROOT"/alongside-*.css "$ROOT"/alongside-notes.html "$ROOT"/LICENSE "$ROOT"/THIRD-PARTY-NOTICES.md "$ROOT"/package.json; do
  [ -f "$f" ] && cp "$f" "$STAGE/server/"
done
mkdir -p "$STAGE/server/docs"
[ -f "$ROOT/docs/eula.zh.md" ] && cp "$ROOT/docs/eula.zh.md" "$STAGE/server/docs/"
[ -f "$ROOT/docs/privacy.zh.md" ] && cp "$ROOT/docs/privacy.zh.md" "$STAGE/server/docs/"
cp -a "$ROOT/vendor" "$STAGE/server/vendor"
cp -a "$ROOT/bn-assets" "$STAGE/server/bn-assets"
rm -f "$STAGE/server/bn-assets/agent-misans-regular.woff2"
cp -a "$ROOT/.voice-runtime/node_modules" "$STAGE/server/node_modules"
find "$STAGE/server" -type f \( -name "*.js.map" -o -name "*.css.map" -o -name "*.d.ts.map" \) -delete

echo "=== Uncompressed stage breakdown ==="
du -sh "$STAGE" "$STAGE/alongside.exe" "$STAGE/node/node.exe" "$STAGE/server"

echo "=== [2/3] Building NSIS installer ==="
makensis -V2 \
  -DAPP_VERSION="$VERSION" \
  -DOUT_FILE="$OUT_EXE" \
  -DSTAGE_DIR="$STAGE" \
  -DICON_FILE="$ROOT/src-tauri/icons/icon.ico" \
  "$ROOT/src-tauri/installer/alongside.nsi"

echo "=== [3/3] Result ==="
ls -lh "$OUT_EXE"
sha256sum "$OUT_EXE" > "$OUT_DIR/SHA256SUMS.txt"
cat "$OUT_DIR/SHA256SUMS.txt"
