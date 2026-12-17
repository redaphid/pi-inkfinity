#!/usr/bin/env bash
# parity/diff.sh <ours.png> <ref.png> <out-prefix>
#
# Compare two renders with ffmpeg and write <out-prefix>-diff.png (per-pixel difference) and
# <out-prefix>-sbs.png (side by side). Prints PSNR and SSIM as `PSNR <avg>` / `SSIM <all>`.
# Identical images print `PSNR inf`.
#
# ffmpeg n9.1 rejects the task's `[a][1:v]scale2ref=...` form ("More input link labels ... for
# filter 'scale'"), so we normalise both inputs to even dimensions directly. The parity harness
# already renders ours at the reference size, so this is an identity scale; the even rounding is
# what psnr/ssim/blend require.
set -euo pipefail

ours=$1; ref=$2; prefix=$3
if [ ! -f "$ours" ]; then echo "diff.sh: missing $ours" >&2; exit 2; fi
if [ ! -f "$ref" ]; then echo "diff.sh: missing $ref" >&2; exit 2; fi
mkdir -p "$(dirname "$prefix")"

EVEN='[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[a];[1:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[b];[a][b]'

psnr=$(ffmpeg -hide_banner -i "$ours" -i "$ref" -lavfi "${EVEN}psnr" -f null - 2>&1 \
  | grep -oE 'average:[^ ]+' | head -1 | cut -d: -f2)
ssim=$(ffmpeg -hide_banner -i "$ours" -i "$ref" -lavfi "${EVEN}ssim" -f null - 2>&1 \
  | grep -oE 'All:[0-9.]+' | head -1 | cut -d: -f2)

ffmpeg -hide_banner -loglevel error -y -i "$ours" -i "$ref" -lavfi \
  "[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[a];[1:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[b];[a][b]blend=all_mode=difference" \
  -frames:v 1 "${prefix}-diff.png"

ffmpeg -hide_banner -loglevel error -y -i "$ours" -i "$ref" -lavfi \
  "[0:v]scale=-2:720[a];[1:v]scale=-2:720[b];[a][b]hstack" \
  -frames:v 1 "${prefix}-sbs.png"

printf 'PSNR %s\nSSIM %s\n' "${psnr:-inf}" "${ssim:-0}"
