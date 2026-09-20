#!/usr/bin/env bash
# E2E 环境编排：隔离桥接+DB、mock 模型，输出连接参数（供后续 agent-browser 步骤使用）
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP=$(mktemp -d /tmp/alongside-e2e-XXXX)
BRIDGE_PORT=$(( 23000 + RANDOM % 2000 ))
MODEL_PORT=$(( 25000 + RANDOM % 2000 ))
TOKEN="E2E_TOKEN_$$"
for f in alongside-bridge.js alongside-notes.html alongside-pm.js alongside-pm.css; do cp "$ROOT/$f" "$TMP/"; done
printf '%s\n' "$TOKEN" > "$TMP/.alongside-token"; chmod 600 "$TMP/.alongside-token"
node "$TMP/alongside-bridge.js" "$BRIDGE_PORT" > "$TMP/bridge.log" 2>&1 &
BRIDGE_PID=$!
node "$ROOT/docs/e2e/mock-model.js" "$MODEL_PORT" > "$TMP/model.log" 2>&1 &
MODEL_PID=$!
for i in $(seq 1 60); do curl -sf "http://127.0.0.1:$BRIDGE_PORT/" >/dev/null && break; sleep 0.1; done
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$MODEL_PORT/" --max-time 1 >/dev/null 2>&1 && break; sleep 0.1; done
echo "OK URL=http://127.0.0.1:$BRIDGE_PORT MODEL_PORT=$MODEL_PORT TOKEN=$TOKEN TMP=$TMP BRIDGE_PID=$BRIDGE_PID MODEL_PID=$MODEL_PID"
