#!/bin/bash
# v5 render: same master pipeline as v4 (4x supersampling, 7680x4320 masters) with three
# quality fixes on top of the identical edit/copy:
#   - temporal supersampling raised to 10 sub-frames with a 90-degree shutter, so fast
#     motion blurs into a continuous streak instead of onion-skin ghosts (v4 P0-1)
#   - SwiftShader rasterisation: ANGLE Metal nondeterministically drops the face
#     triangles under the fringe (custom gl_FragDepth), flipping whole instances black
#     (v4 P0-2); SwiftShader is deterministic AND faster than Metal here
#   - MSAA disabled in the promo scene (the 4x DPR supersampling covers edges)
# Requires the dev server on :5173.
#   ./promo/render-v5.sh [zh|en] [segments...]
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
  rm -rf $OUT/$S-v5-$L $OUT/$S-v5-$L-sub
  node promo/render.mjs --base http://127.0.0.1:$PORT --scene desk --seg $S --lang $L --dpr 4 --gpu swiftshader --mosamples 10 --shutter 0.5 --out $OUT/$S-v5-$L | tail -2
  ffmpeg -v error -y -i $OUT/$S-v5-$L/f%05d.png -vf "scale=1920:1080:flags=lanczos,select='not(mod(n\,20))',scale=480:-1,tile=4x2" -frames:v 1 $OUT/$S-v5-sheet.png
done
node promo/edit-v5.mjs $L
