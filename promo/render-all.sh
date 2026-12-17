#!/bin/bash
# Render every segment twice against the running dev server (npm --prefix app run dev),
# compare the two runs, encode 1080p previews and contact sheets, and splice the rough cut.
#   ./promo/render-all.sh [zh|en]
set -u
cd "$(dirname "$0")/.."
L=${1:-zh}
PORT=${PORT:-5173}
RENDER=${RENDER:-promo/render.mjs}
SEGS="open handoff night chat deliver limit outro"
OUT=promo/out
mkdir -p $OUT
curl -sf -o /dev/null --max-time 5 http://127.0.0.1:$PORT/ || { echo "dev server is not up on :$PORT"; exit 2; }
: > $OUT/rough-all.txt
for S in $SEGS; do
  echo "=== $S"
  rm -rf $OUT/$S-$L $OUT/$S-$L-2
  node $RENDER --base http://127.0.0.1:$PORT --scene desk --seg $S --lang $L --dpr 2 --out $OUT/$S-$L | tail -1
  node $RENDER --base http://127.0.0.1:$PORT --scene desk --seg $S --lang $L --dpr 2 --out $OUT/$S-$L-2 | tail -1
  if node promo/compare.mjs $OUT/$S-$L $OUT/$S-$L-2 > /tmp/cmp-$S.txt 2>&1; then head -2 /tmp/cmp-$S.txt; else echo "COMPARE-FAIL $S"; head -6 /tmp/cmp-$S.txt; fi
  ffmpeg -v error -y -framerate 30 -i $OUT/$S-$L/f%05d.png -vf scale=1920:1080:flags=lanczos -c:v libx264 -crf 14 -pix_fmt yuv420p $OUT/$S-$L.mp4
  N=$(( $(ls $OUT/$S-$L | wc -l) / 8 ))
  ffmpeg -v error -y -i $OUT/$S-$L/f%05d.png -vf "select='not(mod(n\,$N))',scale=480:-1,tile=4x2" -frames:v 1 $OUT/$S-sheet.png
  echo "file '$S-$L.mp4'" >> $OUT/rough-all.txt
done
ffmpeg -v error -y -f concat -safe 0 -i $OUT/rough-all.txt -c copy $OUT/rough-all.mp4
echo "=== rough cut duration (s)"
ffprobe -v error -show_entries format=duration -of csv=p=0 $OUT/rough-all.mp4
