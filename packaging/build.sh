#!/usr/bin/env bash
# Builds the packaged program for the system it runs on, into ./packages:
#   Linux: waymark-<version>-linux-x86_64   Windows (Git Bash): Waymark-<version>-windows.exe
#   macOS: Waymark-<version>-macos-<arm64|x86_64>.dmg
# Needs uv and npm. The release workflow (.github/workflows/release.yml) runs this on all three systems.
#
# Usage: packaging/build.sh [version]     (default: today's date)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd -W 2>/dev/null || pwd)"   # Git Bash on Windows: D:/a/… so uv and PyInstaller (Windows programs) read it
VERSION="${1:-$(date +%Y.%m.%d)}"
VERSION="${VERSION#v}"
OUT="$ROOT/packages"
mkdir -p "$OUT"

(cd frontend && { [ -d node_modules ] || npm ci --silent; } && npm run build --silent)

WORK="$ROOT/build/pyinstaller"
EXTRA=()
# macOS: the Dock integration (reopen opens a tab, Quit stops the server; app/launcher.py)
[ "$(uname -s)" = Darwin ] && EXTRA=(--with pyobjc-framework-Cocoa)
rm -rf "$WORK/dist" "$WORK/work"
mkdir -p "$WORK"
printf '%s\n' "$VERSION" > "$WORK/version.txt"   # inside the program: app/updates.py compares it with GitHub's latest
# its own Python environment, so the build never changes backend/.venv (the one run.sh and the tests use)
export UV_PROJECT_ENVIRONMENT="$WORK/venv"
(cd backend && uv sync --frozen --no-dev --quiet && \
  WAYMARK_VERSION_FILE="$WORK/version.txt" uv run --frozen --no-dev --with 'pyinstaller>=6.11' --with pillow ${EXTRA[@]+"${EXTRA[@]}"} \
    pyinstaller --noconfirm --clean --distpath "$WORK/dist" --workpath "$WORK/work" ../packaging/waymark.spec)

case "$(uname -s)" in
  Linux)
    BIN="$OUT/waymark-$VERSION-linux-$(uname -m)"
    cp "$WORK/dist/waymark" "$BIN" && chmod +x "$BIN"
    TEST=("$BIN") ;;
  Darwin)
    BIN="$OUT/Waymark-$VERSION-macos-$(uname -m).dmg"
    rm -f "$BIN"
    STAGE="$WORK/dmg" && rm -rf "$STAGE" && mkdir -p "$STAGE"
    cp -R "$WORK/dist/Waymark.app" "$STAGE/" && ln -s /Applications "$STAGE/Applications"
    # hdiutil fails now and then on CI runners ("Resource busy"), with nothing wrong in the app: try a few times
    for try in 1 2 3 4; do
      hdiutil create -volname Waymark -srcfolder "$STAGE" -ov -format UDZO "$BIN" && break
      [ "$try" = 4 ] && { echo "build.sh: hdiutil failed 4 times" >&2; exit 1; }
      echo "build.sh: hdiutil failed (try $try), trying again" >&2; rm -f "$BIN"; sleep $((try * 10))
    done
    TEST=("$WORK/dist/Waymark.app/Contents/MacOS/Waymark") ;;
  MINGW*|MSYS*|CYGWIN*)
    BIN="$OUT/Waymark-$VERSION-windows.exe"
    cp "$WORK/dist/Waymark.exe" "$BIN"
    TEST=("$BIN") ;;
  *) echo "build.sh: unknown system $(uname -s)" >&2; exit 1 ;;
esac

# start it once on an empty data folder: the API and the page must answer
SMOKE="$(mktemp -d)"
if ! CTU_DATA_DIR="$(cygpath -m "$SMOKE" 2>/dev/null || echo "$SMOKE")" "${TEST[@]}" --smoke-test; then
  # a program without a console (Windows, macOS) prints nothing: the reason is in its log
  echo "build.sh: the smoke test failed; its log:" >&2
  tail -40 "$SMOKE/waymark.log" >&2 || true
  exit 1
fi
tail -3 "$SMOKE/waymark.log"
rm -rf "$SMOKE"
echo "build.sh: $(du -h "$BIN" | cut -f1) $BIN"
