#!/bin/sh
# 把 tarball 装进 profile，重启宿主和桌宠，再探一次她的接口。
#
#   ./scripts/deploy.sh                                   # 装 dist 里最新的包
#   ./scripts/deploy.sh /abs/path/whale-girl-bot-0.6.5.tgz
#
# 需要写 ~/.whale-girl 并重启进程，沙箱下会被拒一次、放行即可。
# 只在确认过的地方动手：宿主按端口找 pid，桌宠走 launchctl，绝不全局 pkill。
set -eu
cd "$(dirname "$0")/.."

PROFILE="${WHALE_PROFILE:-whale-day}"
PORT="${WHALE_PORT:-54379}"
# 不要继承外面的 DSH_HOME：这个 shell 里跑的 harness 会把它指到 ~/.ds-bot。
export DSH_HOME="${WHALE_DSH_HOME:-$HOME/.whale-girl}"
export WHALE_HOME="${WHALE_HOME:-$HOME/WhaleGirl/home}"
UI="$WHALE_HOME/ui.json"
LOG="$WHALE_HOME/launch.log"

TGZ="${1:-}"
if [ -z "$TGZ" ]; then
    TGZ=$(ls -t dist/whale-girl-bot-*.tgz 2>/dev/null | head -1 || true)
fi
[ -n "$TGZ" ] || { echo "找不到 tarball；先跑 ./scripts/release.sh"; exit 1; }
# 相对路径会被 pnpm 当成 GitHub 仓库去 resolve，失败时还会把插件从 profile 里摘掉。
TGZ=$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$TGZ")
[ -f "$TGZ" ] || { echo "没有这个文件：$TGZ"; exit 1; }
echo "安装：$TGZ"

if [ ! -d "$DSH_HOME/profiles/$PROFILE" ]; then
    echo "这个 DSH_HOME 下没有 profile $PROFILE：$DSH_HOME/profiles/$PROFILE"
    echo "确认你要装的是哪个 home，再用 WHALE_DSH_HOME=... 指过去。"
    exit 1
fi
echo "DSH_HOME：$DSH_HOME"
BEFORE=$(stat -f %m "$UI" 2>/dev/null || echo 0)

echo "== 装进 profile $PROFILE"
dsh plugin --profile "$PROFILE" remove whale-girl-bot 2>&1 | tail -2 || true
dsh plugin --profile "$PROFILE" add "$TGZ" --offline 2>&1 | tail -3

INST="$DSH_HOME/profiles/$PROFILE/node_modules/whale-girl-bot"
[ -d "$INST" ] || { echo "装完没有 $INST"; exit 1; }
grep -q "/whale/talk/image" "$INST/life.mjs" || { echo "装进去的 life.mjs 还是旧的"; exit 1; }
[ -f "$INST/desktop/pet/rich.py" ] || { echo "装进去的桌宠半缺 rich.py"; exit 1; }
echo "装好了：$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$INST/package.json")"

echo "== 重启宿主（端口 ${PORT}）"
PID=$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | awk 'NR==2{print $2}')
if [ -n "${PID:-}" ]; then
    echo "停掉旧宿主 pid=$PID"
    kill "$PID" 2>/dev/null || true
    for _ in $(seq 1 60); do
        sleep 0.5
        kill -0 "$PID" 2>/dev/null || break
    done
fi
nohup env WHALE_HOME="$WHALE_HOME" DSH_HOME="$DSH_HOME" DSH_PERMISSION_MODE=danger-full-access \
    dsh --profile "$PROFILE" --no-open --port "$PORT" >>"$LOG" 2>&1 &
echo "新宿主 pid=$!"

READY=""
for _ in $(seq 1 90); do
    sleep 1
    NOW=$(stat -f %m "$UI" 2>/dev/null || echo 0)
    if [ "$NOW" != "$BEFORE" ]; then
        if python3 -c "import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get('origin') else 1)" "$UI" 2>/dev/null; then
            READY=1
            break
        fi
    fi
done
if [ -z "$READY" ]; then
    echo "宿主没起来。launch.log 末尾："
    tail -20 "$LOG" | sed -E 's/token=[A-Za-z0-9_-]+/token=***/g'
    exit 1
fi
echo "宿主就绪：$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['origin'])" "$UI")"

echo "== 重启桌宠"
launchctl kickstart -k gui/"$(id -u)"/com.whalegirl.pet
sleep 3

echo "== 探一次她的接口"
python3 - "$UI" <<'PY'
import json, sys, urllib.parse, urllib.request
ui = json.load(open(sys.argv[1]))
url = "%s/whale/talk/recent?x=1&k=%s" % (ui["origin"], urllib.parse.quote(ui["secret"]))
with urllib.request.urlopen(url, timeout=20) as response:
    body = json.loads(response.read())
messages = body.get("messages") or []
print("recent：%d 条，running=%s，每条都带 images=%s" % (
    len(messages), body.get("running"), all("images" in m for m in messages)))
PY

echo
echo "完成。桌宠日志：$WHALE_HOME/pet.log"
