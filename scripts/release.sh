#!/bin/sh
# 打包一个新版本：先验证，再升版本号，再打 tarball。
#
#   ./scripts/release.sh            # 补丁位 +1（0.6.4 → 0.6.5）
#   ./scripts/release.sh 0.7.0      # 指定版本
#   ./scripts/release.sh --skip-verify
#
# 只打包，不安装；装用 scripts/deploy.sh。
set -eu
cd "$(dirname "$0")/.."

SKIP=""
VERSION=""
for arg in "$@"; do
    case "$arg" in
        --skip-verify) SKIP=1 ;;
        *) VERSION="$arg" ;;
    esac
done

if [ -z "$SKIP" ]; then
    ./verify.sh || { echo "验证没过，不打包"; exit 1; }
fi

if [ -z "$VERSION" ]; then
    VERSION=$(python3 - <<'PY'
import json
parts = json.load(open("host/package.json"))["version"].split(".")
parts[-1] = str(int(parts[-1]) + 1)
print(".".join(parts))
PY
)
fi

python3 - "$VERSION" <<'PY'
import json, sys
path = "host/package.json"
data = json.load(open(path))
data["version"] = sys.argv[1]
open(path, "w").write(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
PY
echo "版本：$VERSION"

# npm 的缓存目录在 ~/.npm，沙箱下写不进去；指到 /tmp。
mkdir -p dist
npm pack ./host --cache "${TMPDIR:-/tmp}/wg-npm-cache" --pack-destination dist 2>&1 | tail -2
TGZ="$(pwd)/dist/whale-girl-bot-$VERSION.tgz"
[ -f "$TGZ" ] || { echo "没打出来：$TGZ"; exit 1; }

echo
echo "tarball：$TGZ"
echo "下一步（要放行写 ~/.whale-girl）：./scripts/deploy.sh \"$TGZ\""
