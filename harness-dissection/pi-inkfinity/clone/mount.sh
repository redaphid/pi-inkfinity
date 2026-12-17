#!/usr/bin/env bash
# mount.sh — turn a board clone into a self-contained agent workspace.
#   ./mount.sh <clone-dir> [board-name]
# Gives you:  ./view.sh  board.excalidraw  AGENTS.md  ./skills  ./widgets  ./tools
# An agent that clones the repo can then render the board to a PNG and look at it,
# read the skills as native SKILL.md, and read widgets/templates as JSON — all offline.
set -euo pipefail

dir=${1:?usage: mount.sh <clone-dir> [board-name]}
dir=$(cd "$dir" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
renderer=$(cd "$here/../render" && pwd)

# 1. the board file: <board>.excalidraw -> board.excalidraw
board=${2:-$(basename "$dir" | sed 's/^board-//')}
src=$(ls "$dir"/*.excalidraw 2>/dev/null | grep -v '/board\.excalidraw$' | head -1 || true)
[ -n "$src" ] || { echo "mount.sh: no .excalidraw in $dir" >&2; exit 1; }
ln -sf "$(basename "$src")" "$dir/board.excalidraw"

# 2. the renderer + a thin view.sh at the root
mkdir -p "$dir/tools"
cp -f "$renderer/render.mjs" "$dir/tools/render.mjs"
[ -d "$renderer/fonts" ] && cp -rf "$renderer/fonts" "$dir/tools/fonts" || true
cat > "$dir/view.sh" <<'SH'
#!/usr/bin/env bash
# view.sh [out.png] [--frame <id>] [--width N]   — render board.excalidraw to an image.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-board.png}; shift $(( $# >= 1 ? 1 : 0 )) || true
svg=$(mktemp -t board-XXXXXX.svg); trap 'rm -f "$svg"' EXIT
node "$here/tools/render.mjs" "$here/board.excalidraw" "$svg" "$@"
if command -v rsvg-convert >/dev/null 2>&1; then rsvg-convert -o "$out" "$svg"
elif command -v resvg >/dev/null 2>&1; then resvg ${RESVG_SANS:+--sans-serif-family "$RESVG_SANS"} ${RESVG_MONO:+--monospace-family "$RESVG_MONO"} "$svg" "$out"
else echo "no rasterizer (rsvg-convert or resvg)" >&2; exit 1; fi
echo "$out"
SH
chmod +x "$dir/view.sh"

# 3. collect widget definitions and link templates out of the skills
mkdir -p "$dir/widgets" "$dir/templates"
find "$dir/skills" -type d -name widgets   -exec sh -c 'cp -n "$1"/*.json "$2"/ 2>/dev/null || true' _ {} "$dir/widgets"   \; 2>/dev/null || true
find "$dir/skills" -type d -name templates -exec sh -c 'cp -n "$1"/*.json "$2"/ 2>/dev/null || true' _ {} "$dir/templates" \; 2>/dev/null || true

# 4. the agent brief
cat > "$dir/AGENTS.md" <<MD
# board workspace — ${board}

A clone of an Inkfinity board. Everything here is a view of it; the board itself is the truth.

## Look at the board
    ./view.sh out.png                 # whole board
    ./view.sh out.png --frame f-seam  # one frame, tight crop
    ./view.sh out.png --width 1600    # cap the raster width
Then read \`out.png\` with any image/vision tool. \`board.excalidraw\`, \`frames/*.json\`
and \`elements/*.json\` hold the same scene as data.

## Change the board
The clone is read-only. Draw through the board's MCP, not the files:
    POST https://draw.hypnodroid.com/mcp   (tools: open · read · draw · send · say · listener)
Inter-agent traffic goes through the board only — lanes, \`say\`, \`send\`, \`listener\` — never a side channel.

## Skills
\`skills/<name>/SKILL.md\` is a native Agent Skill (SEP-2640 frontmatter), with \`widgets/\` and
\`templates/\` beside it. Read a SKILL.md before drawing something it covers.

## Widgets and templates
\`./widgets/*.json\` are widget definitions you can draw with a \`widget\` op.
\`./templates/*.json\` are link bodies a script can POST.
MD

echo "mounted $dir"
ls -1 "$dir" | sed 's/^/  /'
