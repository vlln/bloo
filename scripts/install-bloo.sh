#!/bin/sh
# Bloo (蓝莓鲸) macOS 一键安装脚本：
# 自动下载最新 Release、安装到 /Applications/Bloo.app、清除 quarantine 隔离标记、补齐 dsh CLI 并启动。
#
# 用法：
#   curl -fsSL https://happy.paper2any.com/bloo/install.sh | sh
set -eu

if [ "$(uname -s)" != "Darwin" ]; then
    echo "仅支持 macOS（当前系统：$(uname -s)）" >&2
    exit 1
fi

ARCH="$(uname -m)"
if [ "$ARCH" != "arm64" ]; then
    echo "当前仅提供 Apple Silicon (arm64) 预览构建，检测到架构：$ARCH" >&2
    exit 1
fi

LATEST_URL="${BLOO_LATEST_URL:-https://github.com/vlln/bloo/releases/latest/download/latest.json}"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/bloo-install.XXXXXX")"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

echo "==> 1/4 获取最新版本信息"
MANIFEST="$TMP_DIR/latest.json"
curl -fsSL --retry 2 --connect-timeout 15 "$LATEST_URL" -o "$MANIFEST"

PARSED="$(python3 - "$MANIFEST" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
plat = data.get("platforms", {}).get("darwin-aarch64", {})
ver = data.get("version", "")
url = plat.get("url", "")
if not ver or not url:
    sys.exit(1)
print(ver)
print(url)
PY
)"
VERSION="$(printf '%s\n' "$PARSED" | sed -n '1p')"
TAR_URL="$(printf '%s\n' "$PARSED" | sed -n '2p')"
echo "    发现版本：v${VERSION}"

echo "==> 2/4 下载 Bloo v${VERSION}"
TAR_FILE="$TMP_DIR/Bloo.app.tar.gz"
curl -fL --retry 2 --connect-timeout 15 --progress-bar "$TAR_URL" -o "$TAR_FILE"

echo "==> 3/4 安装到 /Applications/Bloo.app 并放行 macOS 安全标记"
tar -xzf "$TAR_FILE" -C "$TMP_DIR"
[ -d "$TMP_DIR/Bloo.app" ] || { echo "压缩包内未找到 Bloo.app" >&2; exit 1; }

if pgrep -f "/Applications/Bloo\.app/Contents/MacOS/whale-girl-client" >/dev/null 2>&1; then
    osascript -e 'tell application "Bloo" to quit' >/dev/null 2>&1 || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        pgrep -f "/Applications/Bloo\.app/Contents/MacOS/whale-girl-client" >/dev/null 2>&1 || break
        sleep 0.5
    done
fi

DEST="/Applications/Bloo.app"
BACKUP="/Applications/.Bloo.app.prev.$$"
if [ -d "$DEST" ]; then
    mv "$DEST" "$BACKUP"
fi
if mv "$TMP_DIR/Bloo.app" "$DEST"; then
    rm -rf "$BACKUP"
else
    [ -d "$BACKUP" ] && mv "$BACKUP" "$DEST"
    echo "安装到 /Applications/Bloo.app 失败" >&2
    exit 1
fi
xattr -cr "$DEST" 2>/dev/null || true

echo "==> 4/4 检查 DeepSeek Harness (dsh) 运行底座"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if command -v dsh >/dev/null 2>&1; then
    echo "    已检测到 dsh：$(command -v dsh)"
elif command -v npm >/dev/null 2>&1; then
    echo "    未检测到 dsh，正在安装到 ~/.local（无需 sudo）…"
    mkdir -p "$HOME/.local"
    npm install -g @deepseek-ai/dsh@latest --prefix "$HOME/.local"
    echo "    dsh 安装完成：$HOME/.local/bin/dsh"
else
    echo "    提示：尚未安装 Node.js / npm，请先安装 Node.js 22+（https://nodejs.org），"
    echo "    随后打开 Bloo 点击「一键安装运行环境」即可自动完成。"
fi

echo
echo "Bloo v${VERSION} 安装完成！正在启动…"
open -a "$DEST"
