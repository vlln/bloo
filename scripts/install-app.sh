#!/bin/sh
# 将已核验的 Bloo.app 安全安装到 /Applications/Bloo.app。
# 仅在人工显式确认发版/装机时运行；绝不执行全局 pkill。
set -eu
cd "$(dirname "$0")/.."

SRC="app/src-tauri/target/release/bundle/macos/Bloo.app"
DEST="/Applications/Bloo.app"
LEGACY_DEST="/Applications/Whale Girl.app"
BACKUP="/Applications/.Bloo.app.prev.$$"

[ -d "$SRC" ] || { echo "未找到构建产物：$SRC（请先运行 ./scripts/build-app.sh）" >&2; exit 1; }
[ -f "$SRC/Contents/Resources/plugins/whale-girl-bot.tgz" ] || { echo "构建产物不完整（缺 plugins/whale-girl-bot.tgz）" >&2; exit 1; }

if pgrep -f "/Applications/(Bloo|Whale Girl)\.app/Contents/MacOS/whale-girl-client" >/dev/null 2>&1; then
    echo "检测到 Bloo / Whale Girl 正在运行，请先退出应用后再安装。" >&2
    exit 1
fi

VERSION=$(tar -xOf "$SRC/Contents/Resources/plugins/whale-girl-bot.tgz" package/package.json | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log(d.version)')
echo "准备安装 Bloo.app v$VERSION -> $DEST"

if [ -d "$DEST" ]; then
    mv "$DEST" "$BACKUP"
fi

if cp -R "$SRC" "$DEST"; then
    rm -rf "$BACKUP"
    if [ -d "$LEGACY_DEST" ]; then
        rm -rf "$LEGACY_DEST"
        echo "已清理旧名称应用：$LEGACY_DEST"
    fi
    echo "安装完成：$DEST (v$VERSION)"
    echo "首次打开时将自动按新版本号升级本机 whale-day profile 插件。"
else
    if [ -d "$BACKUP" ]; then
        mv "$BACKUP" "$DEST"
    fi
    echo "安装失败，已回滚原版本。" >&2
    exit 1
fi
