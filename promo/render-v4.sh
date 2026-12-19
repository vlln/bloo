#!/bin/bash
# v4 render: quality upgrade only — 4x supersampling (dpr 4 -> 7680x4320 master, downscaled
# to 1080p in the edit) plus temporal supersampling for motion blur (6 sub-frame poses per
# output frame, 180-degree shutter). Cuts, rhythm and copy are unchanged from v3.
# Requires the dev server on :5173.
#   ./promo/render-v4.sh [zh|en] [segments...]
set -u
cd "$(dirname "$0")/.."
L=${1:-zh}
shift 2>/dev/null || true
PORT=${PORT:-5173}
SEGS=${*:-open handoff night chat deliver limit outro}
OUT=promo/out
mkdir -p $OUT
curl -sf -o /dev/null --max-time 5 http://127.0.0.1:$PORT/ || { echo "dev server is not up on :$PORT"; exit 2; }
for S in $SEGS; do
  echo "=== $S"
  rm -rf $OUT/$S-v4-$L $OUT/$S-v4-$L-sub
  node promo/render.mjs --base http://127.0.0.1:$PORT --scene desk --seg $S --lang $L --dpr 4 --mosamples 6 --out $OUT/$S-v4-$L | tail -2
  ffmpeg -v error -y -i $OUT/$S-v4-$L/f%05d.png -vf "scale=1920:1080:flags=lanczos,select='not(mod(n\,20))',scale=480:-1,tile=4x2" -frames:v 1 $OUT/$S-v4-sheet.png
done
node promo/edit-v4.mjs $L
