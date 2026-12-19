#!/bin/bash
# v3 render: every segment once (previous runs and probes were deterministic to +-2/255),
# plus contact sheets for review. Requires the dev server on :5173.
#   ./promo/render-v3.sh [zh|en]
set -u
cd "$(dirname "$0")/.."
L=${1:-zh}
PORT=${PORT:-5173}
SEGS="open handoff night chat deliver limit outro"
OUT=promo/out
mkdir -p $OUT
curl -sf -o /dev/null --max-time 5 http://127.0.0.1:$PORT/ || { echo "dev server is not up on :$PORT"; exit 2; }
for S in $SEGS; do
  echo "=== $S"
  rm -rf $OUT/$S-$L
  node promo/render.mjs --base http://127.0.0.1:$PORT --scene desk --seg $S --lang $L --dpr 2 --out $OUT/$S-$L | tail -1
  N=$(( $(ls $OUT/$S-$L | wc -l) / 8 ))
  ffmpeg -v error -y -i $OUT/$S-$L/f%05d.png -vf "select='not(mod(n\,$N))',scale=480:-1,tile=4x2" -frames:v 1 $OUT/$S-sheet.png
done
node promo/edit-v3.mjs $L
