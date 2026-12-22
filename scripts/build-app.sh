#!/bin/sh
# 统一构建与发版 Pipeline：隔离测试 → 插件 tarball → 飞书 SDK vendor → Tauri 打包 → SHA-256 强核验。
# 默认零工作区污染、零真实环境副作用（不改版本号、不安装到 /Applications）。
#
# 用法：
#   ./scripts/build-app.sh                        # 按当前版本完整构建与核验
#   ./scripts/build-app.sh --bump patch           # 同步 4 处版本号 (patch/minor/major) 后构建
#   ./scripts/build-app.sh --version 0.8.0        # 同步 4 处版本号到指定值后构建
#   ./scripts/build-app.sh --dmg                  # 同时产出 macOS .dmg 分发镜像
#   ./scripts/build-app.sh --skip-tests           # 跳过测试（仅限已刚跑过全量测试时）
set -eu
cd "$(dirname "$0")/.."

SKIP_TESTS=""
BUMP=""
TARGET_VERSION=""
BUNDLES="app"

while [ $# -gt 0 ]; do
    case "$1" in
        --skip-tests|--skip-verify) SKIP_TESTS=1 ;;
        --dmg) BUNDLES="app,dmg" ;;
        --bump)
            shift
            BUMP="${1:-}"
            [ -n "$BUMP" ] || { echo "--bump 需要 patch | minor | major" >&2; exit 1; }
            ;;
        --version)
            shift
            TARGET_VERSION="${1:-}"
            [ -n "$TARGET_VERSION" ] || { echo "--version 需要 X.Y.Z" >&2; exit 1; }
            ;;
        *)
            echo "未知参数：$1" >&2
            exit 1
            ;;
    esac
    shift
done

if [ -n "$BUMP" ] && [ -n "$TARGET_VERSION" ]; then
    echo "--bump 与 --version 不能同时指定" >&2
    exit 1
fi

if [ -n "$BUMP" ] || [ -n "$TARGET_VERSION" ]; then
    echo "== 0/5 同步四处版本号"
    node - "$BUMP" "$TARGET_VERSION" <<'NODE'
const fs = require('node:fs');
const [bump, explicit] = process.argv.slice(2);
const hostPkgPath = 'host/package.json';
const appPkgPath = 'app/package.json';
const tauriConfPath = 'app/src-tauri/tauri.conf.json';
const cargoPath = 'app/src-tauri/Cargo.toml';

const hostPkg = JSON.parse(fs.readFileSync(hostPkgPath, 'utf8'));
let next = explicit;
if (!next) {
  const m = String(hostPkg.version || '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) throw new Error(`Invalid current version: ${hostPkg.version}`);
  let [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (bump === 'major') { maj += 1; min = 0; pat = 0; }
  else if (bump === 'minor') { min += 1; pat = 0; }
  else if (bump === 'patch') { pat += 1; }
  else throw new Error(`Unsupported bump kind: ${bump}`);
  next = `${maj}.${min}.${pat}`;
}
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(next)) {
  throw new Error(`Invalid SemVer target: ${next}`);
}

for (const p of [hostPkgPath, appPkgPath, tauriConfPath]) {
  const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
  obj.version = next;
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}
const cargo = fs.readFileSync(cargoPath, 'utf8');
const nextCargo = cargo.replace(/^version\s*=\s*"[^"]+"/m, `version = "${next}"`);
if (nextCargo === cargo && !cargo.includes(`version = "${next}"`)) {
  throw new Error('Failed to update version in Cargo.toml');
}
fs.writeFileSync(cargoPath, nextCargo, 'utf8');
console.log(`Synced version -> ${next} (host/package.json, app/package.json, tauri.conf.json, Cargo.toml)`);
NODE
fi

VERSION=$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync("host/package.json", "utf8")).version)')
echo "构建版本：${VERSION}（bundles: ${BUNDLES}）"

npm run check

if [ -z "$SKIP_TESTS" ]; then
    echo "== 1/5 运行全量隔离测试"
    npm run test:unit
    npm run test:integration
    (cd app && npm run build && node --test *.test.mjs)
else
    echo "== 1/5 跳过测试，仅构建前端"
    (cd app && npm run build)
fi

echo "== 2/5 打包插件 tarball"
mkdir -p dist
rm -f dist/whale-girl-bot.tgz "dist/whale-girl-bot-$VERSION.tgz"
npm pack ./host --cache "${TMPDIR:-/tmp}/wg-npm-cache" --pack-destination dist 2>&1 | tail -4
SRC="dist/whale-girl-bot-$VERSION.tgz"
[ -f "$SRC" ] || { echo "未找到预期插件包：$SRC" >&2; exit 1; }
cp "$SRC" dist/whale-girl-bot.tgz
echo "已生成：$SRC → dist/whale-girl-bot.tgz"

echo "== 3/5 Vendor 飞书 SDK"
node scripts/vendor-lark-sdk.mjs
[ -d "host/gateway/vendor/@larksuiteoapi/node-sdk" ] || { echo "vendor 缺 @larksuiteoapi/node-sdk" >&2; exit 1; }

echo "== 4/5 构建 Tauri 安装包 ($BUNDLES)"
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ] && [ -f "$HOME/.tauri/bloo.key" ]; then
    export TAURI_SIGNING_PRIVATE_KEY="$(cat "$HOME/.tauri/bloo.key")"
    export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
fi
(cd app && npx tauri build --bundles "$BUNDLES")

if [ "$BUNDLES" = "app,dmg" ]; then
    DMG=$(ls -t app/src-tauri/target/release/bundle/dmg/*.dmg 2>/dev/null | head -1 || true)
    if [ -n "$DMG" ]; then
        echo "== 4.5/5 清理 DMG 窗口隐藏图标位置（防止开启 ⌘⇧. 时重叠）"
        RW_DMG="${TMPDIR:-/tmp}/bloo-rw-$$.dmg"
        MNT_DIR="${TMPDIR:-/tmp}/bloo-mnt-$$"
        rm -f "$RW_DMG"
        mkdir -p "$MNT_DIR"
        hdiutil convert "$DMG" -format UDRW -o "$RW_DMG" >/dev/null
        DEV=$(hdiutil attach -readwrite -noverify -noautoopen -mountpoint "$MNT_DIR" "$RW_DMG" | awk '/^\/dev\// {print $1; exit}')
        VOL_NAME=$(basename "$(ls -d /Volumes/* 2>/dev/null | head -1 || echo Bloo)")
        osascript - "$MNT_DIR" <<'APPLESCRIPT' >/dev/null 2>&1 || true
on run argv
  set mountPath to item 1 of argv
  tell application "Finder"
    set dmgFolder to POSIX file mountPath as alias
    open dmgFolder
    delay 0.5
    tell container window of dmgFolder
      try
        set position of item ".VolumeIcon.icns" to {2000, 2000}
      end try
      try
        set position of item ".fseventsd" to {2000, 2000}
      end try
      try
        set position of item ".DS_Store" to {2000, 2000}
      end try
    end tell
    update dmgFolder without registering applications
    delay 0.5
    close container window of dmgFolder
  end tell
end run
APPLESCRIPT
        sync
        hdiutil detach "$DEV" -quiet || hdiutil detach "$DEV" -force -quiet || true
        rm -f "$DMG"
        hdiutil convert "$RW_DMG" -format UDZO -imagekey zlib-level=9 -o "$DMG" >/dev/null
        rm -f "$RW_DMG"
        rmdir "$MNT_DIR" 2>/dev/null || true
    fi
fi

APP="app/src-tauri/target/release/bundle/macos/Bloo.app"
[ -d "$APP" ] || APP=$(ls -d app/src-tauri/target/release/bundle/macos/*.app 2>/dev/null | head -1 || true)
[ -d "$APP" ] || { echo "未找到构建出的 .app" >&2; exit 1; }

echo "== 5/5 强一致性核验（SHA-256 + 必需文件）"
tar -tzf dist/whale-girl-bot.tgz | grep -q "^package/cordis.patch.yml$" || { echo "tgz 缺 cordis.patch.yml" >&2; exit 1; }
TGZ_VER=$(tar -xOf dist/whale-girl-bot.tgz package/package.json | node -e 'const d = JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log(d.version)')
[ "$TGZ_VER" = "$VERSION" ] || { echo "tgz 版本 ($TGZ_VER) 与 host/package.json ($VERSION) 不一致" >&2; exit 1; }

APP_TGZ="$APP/Contents/Resources/plugins/whale-girl-bot.tgz"
APP_GW="$APP/Contents/Resources/gateway/index.mjs"
[ -f "$APP_TGZ" ] || { echo ".app 缺 plugins/whale-girl-bot.tgz" >&2; exit 1; }
[ -f "$APP_GW" ] || { echo ".app 缺 gateway/index.mjs" >&2; exit 1; }
[ -d "$APP/Contents/Resources/gateway/vendor/@larksuiteoapi/node-sdk" ] || { echo ".app 缺 gateway/vendor/@larksuiteoapi/node-sdk" >&2; exit 1; }
# 贴纸集在 .app 布局里必须落在 Resources/gateway/assets/stickers（gateway 以自身为根解析）；
# 2026-12-04 曾误放 host/assets，repo 内单测全绿但 .app 里解析不到——包内布局断言防回归。
[ -f "$APP/Contents/Resources/gateway/assets/stickers/manifest.json" ] || { echo ".app 缺 gateway/assets/stickers/manifest.json" >&2; exit 1; }

HASH_DIST_TGZ=$(shasum -a 256 dist/whale-girl-bot.tgz | awk '{print $1}')
HASH_APP_TGZ=$(shasum -a 256 "$APP_TGZ" | awk '{print $1}')
[ "$HASH_DIST_TGZ" = "$HASH_APP_TGZ" ] || { echo "SHA-256 不一致：dist/whale-girl-bot.tgz != .app 内置包" >&2; exit 1; }

HASH_SRC_GW=$(shasum -a 256 host/gateway/index.mjs | awk '{print $1}')
HASH_APP_GW=$(shasum -a 256 "$APP_GW" | awk '{print $1}')
[ "$HASH_SRC_GW" = "$HASH_APP_GW" ] || { echo "SHA-256 不一致：host/gateway/index.mjs != .app 内置 gateway" >&2; exit 1; }

echo
echo "构建与核验全部通过："
echo "  版本：v${VERSION}"
echo "  应用：${APP} ($(du -sh "$APP" | cut -f1))"
echo "  插件：${SRC} (sha256:$(printf '%s' "$HASH_DIST_TGZ" | cut -c1-16)…)"
UPDATER_TGZ="app/src-tauri/target/release/bundle/macos/Bloo.app.tar.gz"
UPDATER_SIG="${UPDATER_TGZ}.sig"
if [ -f "$UPDATER_TGZ" ] && [ -f "$UPDATER_SIG" ]; then
    ARCH=$(uname -m)
    TAURI_TARGET="darwin-aarch64"
    [ "$ARCH" = "x86_64" ] && TAURI_TARGET="darwin-x86_64"
    UPDATER_OUT="dist/Bloo_${VERSION}_${ARCH}.app.tar.gz"
    cp "$UPDATER_TGZ" "$UPDATER_OUT"
    cp "$UPDATER_SIG" "${UPDATER_OUT}.sig"
    node - "$VERSION" "$TAURI_TARGET" "$(basename "$UPDATER_OUT")" "${UPDATER_OUT}.sig" <<'NODE'
const fs = require('node:fs');
const [version, target, fileName, sigPath] = process.argv.slice(2);
const signature = fs.readFileSync(sigPath, 'utf8').trim();
const manifest = {
  version,
  notes: `Bloo v${version}`,
  pub_date: new Date().toISOString(),
  platforms: {
    [target]: {
      signature,
      url: `https://github.com/vlln/bloo/releases/download/v${version}/${fileName}`,
    },
  },
};
fs.writeFileSync('dist/latest.json', JSON.stringify(manifest, null, 2) + '\n', 'utf8');
NODE
    echo "  更新包：${UPDATER_OUT} + dist/latest.json (${TAURI_TARGET})"
fi
if [ "$BUNDLES" = "app,dmg" ]; then
    DMG=$(ls -t app/src-tauri/target/release/bundle/dmg/*.dmg 2>/dev/null | head -1 || true)
    [ -n "$DMG" ] && echo "  镜像：${DMG} ($(du -sh "$DMG" | cut -f1))"
fi
echo "如需安装到 /Applications（需显式确认）：./scripts/install-app.sh"
