#!/usr/bin/env bash
set -euo pipefail

BUILD_MODE="release"
for arg in "$@"; do
  case "$arg" in
    --debug) BUILD_MODE="debug" ;;
    *)
      echo "Usage: $0 [--debug]" >&2
      exit 1
      ;;
  esac
done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT/android"
BUILD_DIR="$ANDROID_DIR/build"
if [[ "$BUILD_MODE" == "debug" ]]; then
  OUT_APK="$ROOT/dist/bloo-android-debug.apk"
else
  OUT_APK="$ROOT/dist/bloo-android.apk"
fi

JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$HOME/.local/share/android-sdk}"
BUILD_TOOLS="$ANDROID_SDK_ROOT/build-tools/35.0.0"
PLATFORM_JAR="$ANDROID_SDK_ROOT/platforms/android-35/android.jar"

export PATH="$JAVA_HOME/bin:$BUILD_TOOLS:$PATH"

if [[ ! -f "$PLATFORM_JAR" || ! -x "$BUILD_TOOLS/aapt2" ]]; then
  echo "Missing Android SDK 35 tools under $ANDROID_SDK_ROOT" >&2
  exit 1
fi

KEYSTORE="${BLOO_ANDROID_KEYSTORE:-$HOME/.tauri/bloo-android.keystore}"
KEY_ALIAS="${BLOO_ANDROID_KEY_ALIAS:-bloo}"
KEY_PASS="${BLOO_ANDROID_KEY_PASS:-bloo-android-local}"

if [[ ! -f "$KEYSTORE" ]]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -storepass "$KEY_PASS" \
    -keypass "$KEY_PASS" \
    -dname "CN=Bloo, O=WhaleGirl, C=CN" >/dev/null
fi

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$BUILD_DIR/res_compiled" "$ROOT/dist"
mkdir -p "$ANDROID_DIR/res/mipmap-xxxhdpi"

if command -v sips >/dev/null 2>&1; then
  sips -z 192 192 "$ROOT/app/public/favicon.png" --out "$ANDROID_DIR/res/mipmap-xxxhdpi/ic_launcher.png" >/dev/null
else
  cp "$ROOT/app/public/favicon.png" "$ANDROID_DIR/res/mipmap-xxxhdpi/ic_launcher.png"
fi

echo "[1/6] Compiling resources (aapt2 compile)..."
"$BUILD_TOOLS/aapt2" compile --dir "$ANDROID_DIR/res" -o "$BUILD_DIR/res.zip"

MANIFEST_PATH="$ANDROID_DIR/AndroidManifest.xml"
if [[ "$BUILD_MODE" == "debug" ]]; then
  MANIFEST_PATH="$BUILD_DIR/AndroidManifest.debug.xml"
  sed 's/<application/<application android:debuggable="true"/' "$ANDROID_DIR/AndroidManifest.xml" > "$MANIFEST_PATH"
fi

echo "[2/6] Linking APK skeleton (aapt2 link, mode=$BUILD_MODE)..."
"$BUILD_TOOLS/aapt2" link \
  -I "$PLATFORM_JAR" \
  --manifest "$MANIFEST_PATH" \
  --java "$BUILD_DIR/gen" \
  -o "$BUILD_DIR/unsigned.apk" \
  --auto-add-overlay \
  "$BUILD_DIR/res.zip"

echo "[3/6] Compiling Java sources (javac)..."
find "$ANDROID_DIR/src" "$BUILD_DIR/gen" -name '*.java' > "$BUILD_DIR/sources.txt"
"$JAVA_HOME/bin/javac" \
  -source 11 -target 11 \
  -encoding UTF-8 \
  -classpath "$PLATFORM_JAR" \
  -d "$BUILD_DIR/classes" \
  @"$BUILD_DIR/sources.txt"

echo "[4/6] Dexing bytecode (d8)..."
find "$BUILD_DIR/classes" -name '*.class' > "$BUILD_DIR/classes.txt"
"$BUILD_TOOLS/d8" \
  --lib "$PLATFORM_JAR" \
  --min-api 26 \
  --output "$BUILD_DIR/dex" \
  $(cat "$BUILD_DIR/classes.txt")

echo "[5/6] Packaging & aligning APK..."
cp "$BUILD_DIR/dex/classes.dex" "$BUILD_DIR/classes.dex"
(cd "$BUILD_DIR" && zip -q -u unsigned.apk classes.dex)
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unsigned.apk" "$BUILD_DIR/aligned.apk"

echo "[6/6] Signing & verifying APK..."
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEY_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --out "$OUT_APK" \
  "$BUILD_DIR/aligned.apk"

"$BUILD_TOOLS/apksigner" verify --verbose "$OUT_APK"
ls -lh "$OUT_APK"
