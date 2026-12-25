#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APK="$ROOT/dist/bloo-android.apk"
PKG="com.whalegirl.bloo"
OUT_DIR="$ROOT/dist/android-e2e"
ADB="${ADB:-$(command -v adb || echo "$HOME/.local/share/android-sdk/platform-tools/adb")}"

MIRROR=0
WAIT=0
SKIP_INSTALL=0
for arg in "$@"; do
  case "$arg" in
    --mirror) MIRROR=1 ;;
    --wait) WAIT=1 ;;
    --skip-install) SKIP_INSTALL=1 ;;
    *) echo "Usage: $0 [--mirror] [--wait] [--skip-install]" >&2; exit 1 ;;
  esac
done

if [[ ! -x "$ADB" ]]; then
  echo "adb not found at $ADB" >&2
  exit 1
fi
if [[ ! -f "$APK" ]]; then
  echo "APK not found at $APK; run ./scripts/build-android.sh first" >&2
  exit 1
fi

if [[ "$WAIT" -eq 1 ]]; then
  echo "Waiting for Android device..."
  "$ADB" wait-for-device
fi

DEV_LINE="$("$ADB" devices | awk 'NR>1 && $2=="device" {print $1; exit}')"
if [[ -z "$DEV_LINE" ]]; then
  echo "No authorized Android device connected. Current adb devices:" >&2
  "$ADB" devices -l >&2
  exit 2
fi

echo "Using Android device: $DEV_LINE"
if [[ "$MIRROR" -eq 1 ]]; then
  if command -v scrcpy >/dev/null 2>&1; then
    nohup scrcpy --serial "$DEV_LINE" --window-title "Bloo Android" >/tmp/bloo-scrcpy.log 2>&1 &
    echo "Started scrcpy mirror window (pid=$!)"
  else
    echo "scrcpy not installed; skipping mirror" >&2
  fi
fi

mkdir -p "$OUT_DIR"
"$ADB" -s "$DEV_LINE" logcat -c

if [[ "$SKIP_INSTALL" -eq 1 ]]; then
  echo "[1/5] Skipping APK install (--skip-install); granting POST_NOTIFICATIONS..."
else
  echo "[1/5] Installing APK and granting POST_NOTIFICATIONS..."
  "$ADB" -s "$DEV_LINE" install --no-incremental -r "$APK"
fi
"$ADB" -s "$DEV_LINE" shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS >/dev/null 2>&1 || true

echo "[2/5] Launching MainActivity..."
"$ADB" -s "$DEV_LINE" shell am start -W -n "$PKG/.MainActivity" >/dev/null
sleep 3
"$ADB" -s "$DEV_LINE" exec-out screencap -p > "$OUT_DIR/01-launch.png"

echo "[3/5] Testing ACTION_SEND share intent..."
"$ADB" -s "$DEV_LINE" shell am start -a android.intent.action.SEND -t text/plain -n "$PKG/.MainActivity" \
  --es android.intent.extra.TEXT "真机分享测试 https://happy.paper2any.com" >/dev/null
sleep 1.5
"$ADB" -s "$DEV_LINE" exec-out screencap -p > "$OUT_DIR/02-action-send.png"

echo "[4/5] Testing ACTION_PROCESS_TEXT intent..."
"$ADB" -s "$DEV_LINE" shell am start -a android.intent.action.PROCESS_TEXT -t text/plain -n "$PKG/.MainActivity" \
  --es android.intent.extra.PROCESS_TEXT "真机划词测试" >/dev/null
sleep 1.5
"$ADB" -s "$DEV_LINE" exec-out screencap -p > "$OUT_DIR/03-process-text.png"

echo "[5/5] Testing bloo://pair deep-link intent and Back key..."
"$ADB" -s "$DEV_LINE" shell am start -a android.intent.action.VIEW -d "bloo://pair?pair=invalid_probe" "$PKG" >/dev/null
sleep 2
"$ADB" -s "$DEV_LINE" exec-out screencap -p > "$OUT_DIR/04-deeplink.png"
"$ADB" -s "$DEV_LINE" shell input keyevent 4
sleep 0.5

PID="$("$ADB" -s "$DEV_LINE" shell pidof "$PKG" | tr -d '\r')"
if [[ -z "$PID" ]]; then
  echo "FAIL: $PKG is not running after Intent/Back sequence" >&2
  "$ADB" -s "$DEV_LINE" logcat -d -s AndroidRuntime:E >&2
  exit 1
fi

CRASH_LOG="$("$ADB" -s "$DEV_LINE" logcat -d -s AndroidRuntime:E | grep -A 8 "$PKG" || true)"
if [[ -n "$CRASH_LOG" ]]; then
  echo "FAIL: fatal exception detected for $PKG:" >&2
  echo "$CRASH_LOG" >&2
  exit 1
fi

echo "PASS: Android ADB E2E complete (pid=$PID). Screenshots saved to $OUT_DIR"
ls -lh "$OUT_DIR"/*.png
