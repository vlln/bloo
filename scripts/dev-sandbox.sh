#!/usr/bin/env bash
set -euo pipefail

# Isolated clean-room sandbox lifecycle for Bloo.app.
# Always uses /private/tmp (avoiding macOS /tmp symlink ambiguity) and strips
# terminal proxy/CA env vars so Feishu and external model endpoints connect cleanly.

SANDBOX_DIR="${BLOO_SANDBOX_DIR:-/private/tmp/bloo-fresh-ux}"
SOURCE_APP="${BLOO_SOURCE_APP:-/Applications/Bloo.app}"
APP_BUNDLE="${SANDBOX_DIR}/Bloo.app"
APP_BIN="${APP_BUNDLE}/Contents/MacOS/whale-girl-client"
ENDPOINTS_FILE="${SANDBOX_DIR}/root/runtime/endpoints.json"

stop_sandbox() {
  local pids=()
  if [[ -f "${ENDPOINTS_FILE}" ]]; then
    while IFS= read -r p; do
      [[ -n "${p}" && "${p}" =~ ^[0-9]+$ ]] && pids+=("${p}")
    done < <(node -e '
      const fs = require("node:fs");
      try {
        const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        for (const k of ["host", "gateway"]) if (d[k]?.pid) console.log(d[k].pid);
      } catch {}
    ' "${ENDPOINTS_FILE}" 2>/dev/null || true)
  fi
  while IFS= read -r p; do
    [[ -n "${p}" && "${p}" =~ ^[0-9]+$ ]] && pids+=("${p}")
  done < <(pgrep -f "${APP_BIN}" 2>/dev/null || true)

  if (( ${#pids[@]} > 0 )); then
    kill "${pids[@]}" 2>/dev/null || true
    sleep 1
  fi
}

launch_sandbox() {
  if [[ ! -d "${SOURCE_APP}" ]]; then
    echo "error: ${SOURCE_APP} not found; run ./scripts/install-app.sh first" >&2
    exit 1
  fi
  mkdir -p "${SANDBOX_DIR}/root" "${SANDBOX_DIR}/home" "${SANDBOX_DIR}/logs"
  rm -rf "${APP_BUNDLE}"
  ditto "${SOURCE_APP}" "${APP_BUNDLE}"

  env \
    -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy \
    -u NODE_EXTRA_CA_CERTS -u SSL_CERT_FILE -u CURL_CA_BUNDLE -u REQUESTS_CA_BUNDLE \
    -u AWS_CA_BUNDLE -u GIT_SSL_CAINFO -u GRPC_DEFAULT_SSL_ROOTS_FILE_PATH -u PIP_CERT -u npm_config_cafile \
    WHALE_ROOT="${SANDBOX_DIR}/root" \
    WHALE_HOME="${SANDBOX_DIR}/home" \
    WHALE_DATA="${SANDBOX_DIR}/home" \
    WHALE_LOG="${SANDBOX_DIR}/logs" \
    nohup "${APP_BIN}" >"${SANDBOX_DIR}/app.out" 2>&1 &
  local app_pid=$!

  local i
  for i in $(seq 1 20); do
    if [[ -f "${ENDPOINTS_FILE}" ]] && grep -q '"token=' "${ENDPOINTS_FILE}" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done

  echo "Bloo sandbox launched (PID=${app_pid}, dir=${SANDBOX_DIR})"
  if [[ -f "${ENDPOINTS_FILE}" ]]; then
    cat "${ENDPOINTS_FILE}"
  else
    echo "warning: ${ENDPOINTS_FILE} not ready yet; check ${SANDBOX_DIR}/app.out"
  fi
}

status_sandbox() {
  echo "Sandbox dir: ${SANDBOX_DIR}"
  pgrep -fl "${APP_BIN}" || echo "App process: not running"
  if [[ -f "${ENDPOINTS_FILE}" ]]; then
    echo "Endpoints:"
    cat "${ENDPOINTS_FILE}"
  else
    echo "Endpoints: (none)"
  fi
}

cmd="${1:-status}"
case "${cmd}" in
  refresh)
    stop_sandbox
    launch_sandbox
    ;;
  reset)
    stop_sandbox
    rm -rf "${SANDBOX_DIR}/root" "${SANDBOX_DIR}/home" "${SANDBOX_DIR}/logs" "${SANDBOX_DIR}/app.out"
    launch_sandbox
    ;;
  stop)
    stop_sandbox
    echo "Bloo sandbox stopped (${SANDBOX_DIR})"
    ;;
  status)
    status_sandbox
    ;;
  *)
    echo "Usage: $0 {status|refresh|reset|stop}" >&2
    exit 1
    ;;
esac
