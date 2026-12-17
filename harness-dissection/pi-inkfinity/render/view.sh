#!/usr/bin/env bash
# view.sh — render a board clone to an image, no login, no network.
#   ./view.sh [board.excalidraw] [out.png] [--frame <id>] [--width N] [--background '#hex']
# render.mjs makes the SVG (pure JS, no deps); rsvg-convert or resvg makes the PNG.
# In a Worker, swap resvg for @resvg/resvg-wasm behind the same contract.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
board=${1:-board.excalidraw}
out=${2:-${board%.excalidraw}.png}
shift $(( $# >= 2 ? 2 : $# )) || true

svg=$(mktemp -t inkfinity-XXXXXX.svg)
trap 'rm -f "$svg"' EXIT

node "$here/render.mjs" "$board" "$svg" "$@"

if command -v rsvg-convert >/dev/null 2>&1; then
  rsvg-convert -o "$out" "$svg"                       # librsvg uses fontconfig, generics just work
elif command -v resvg >/dev/null 2>&1; then
  extra=()
  [ -n "${RESVG_SANS:-}" ]  && extra+=(--sans-serif-family "$RESVG_SANS")
  [ -n "${RESVG_MONO:-}" ]  && extra+=(--monospace-family "$RESVG_MONO")
  resvg "${extra[@]}" "$svg" "$out"
elif command -v rsvg-convert >/dev/null 2>&1 || command -v convert >/dev/null 2>&1; then
  convert "$svg" "$out"
else
  echo "view.sh: no rasterizer (need rsvg-convert or resvg). The SVG is at $svg" >&2
  exit 1
fi

bytes=$(wc -c < "$out" | tr -d ' ')
echo "$out ($bytes bytes)"
