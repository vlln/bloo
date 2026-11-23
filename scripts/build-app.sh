#!/bin/sh
# 打「鲸鱼娘.app」：先按 release.sh 产插件 tarball，再把它作为 resource 打进了 Tauri 包。
#
#   ./scripts/build-app.sh             # 完整跑：release.sh（含 verify）+ vite build + tauri build
#   ./scripts/build-app.sh --skip-verify
#
# 产物：
#   dist/whale-girl-bot-<ver>.tgz                          插件包（也可单独分发）
#   dist/whale-girl-bot.tgz                              打进 app 的那份（固定名，resources 引用它）
#   app/src-tauri/target/release/bundle/macos/鲸鱼娘.app
#
# 前置：本机装有 dsh、node、pnpm/npm、cargo + Tauri 依赖（app/node_modules）。
set -eu
cd "$(dirname "$0")/.."

SKIP=""
for arg in "$@"; do
    case "$arg" in
        --skip-verify) SKIP=1 ;;
    esac
done

echo "== 1/4 打插件 tarball"
if [ -n "$SKIP" ]; then
    ./scripts/release.sh --skip-verify
else
    ./scripts/release.sh
fi

VERSION=$(python3 -c 'import json; print(json.load(open("host/package.json"))["version"])')
SRC="dist/whale-girl-bot-$VERSION.tgz"
[ -f "$SRC" ] || SRC=$(ls -t dist/whale-girl-bot-*.tgz | head -1)
[ -f "$SRC" ] || { echo "没找到插件 tarball"; exit 1; }
cp "$SRC" dist/whale-girl-bot.tgz
echo "内嵌：$SRC → dist/whale-girl-bot.tgz"

echo "== 2/5 vendor 飞书 SDK"
# tauri.conf.json 的 resources 把整个 host/gateway 打进 Resources/gateway/；
# 飞书 SDK 是 optionalDependency，.app 里不会有 node_modules，先 vendor 进去。
node scripts/vendor-lark-sdk.mjs
[ -d "host/gateway/vendor/@larksuiteoapi/node-sdk" ] || { echo "vendor 缺 node-sdk"; exit 1; }

echo "== 3/5 构建前端"
(cd app && npm run build)

echo "== 4/5 打 Tauri 包"
(cd app && npx tauri build --bundles app)

APP=$(ls -d app/src-tauri/target/release/bundle/macos/*.app 2>/dev/null | head -1)
echo "== 5/5 核验"
[ -d "$APP" ] || { echo "没打出 .app"; exit 1; }
tar -tzf dist/whale-girl-bot.tgz | grep -q "package/cordis.patch.yml" || { echo "tgz 缺 cordis.patch.yml"; exit 1; }
[ -f "$APP/Contents/Resources/plugins/whale-girl-bot.tgz" ] || { echo ".app 里缺 plugins/whale-girl-bot.tgz"; exit 1; }
[ -d "$APP/Contents/Resources/gateway" ] || { echo ".app 里缺 gateway/"; exit 1; }
[ -d "$APP/Contents/Resources/gateway/vendor/@larksuiteoapi/node-sdk" ] || { echo ".app 里缺 gateway/vendor/@larksuiteoapi/node-sdk"; exit 1; }

echo
echo "完成：$APP"
echo "体积：$(du -sh "$APP" | cut -f1)"
echo "首次打开若被 Gatekeeper 拦：右键 → 打开；内测分发前可考虑 ad-hoc 签名或公证。"
