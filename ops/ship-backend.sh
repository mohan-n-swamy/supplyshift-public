#!/usr/bin/env bash
# Canonical SupplyShift backend deploy wrapper.
# Enforces: local type-check → VPS pull+rebuild+force-recreate → served V-gate
# (container Up + HTTP 200 on / + optional SERVED_GREP marker in the SERVED html).
# Prints "SUCCESS · <container>=<sha>" ONLY after the served artifact is verified.
#
# Usage:
#   SERVED_GREP="Slot-wise Orders Booked" bash ops/ship-backend.sh
# Env (with defaults):
#   SSH_HOST=ops-host  SERVER_PATH=/opt/supplyshift  CONTAINER=supplyshift
#   SERVICE_PORT=3800  BRANCH=main  SERVED_GREP=""
set -euo pipefail

SSH_HOST="${SSH_HOST:-ops-host}"
SERVER_PATH="${SERVER_PATH:-/opt/supplyshift}"
CONTAINER="${CONTAINER:-supplyshift}"
SERVICE_PORT="${SERVICE_PORT:-3800}"
BRANCH="${BRANCH:-main}"
SERVED_GREP="${SERVED_GREP:-}"

echo "▶ [1/4] Local type-check (tsc --noEmit)"
npm run lint

echo "▶ [2/4] VPS pull + rebuild + force-recreate ($SSH_HOST:$SERVER_PATH)"
# backend-deploy-gate: ignore  (this IS the canonical wrapper)
ssh "$SSH_HOST" "cd '$SERVER_PATH' && git pull origin '$BRANCH' && docker compose up -d --build --force-recreate '$CONTAINER'"

echo "▶ [3/4] Wait for boot"
sleep 8

echo "▶ [4/4] Served V-gate"
SERVER_SHA="$(ssh "$SSH_HOST" "cd '$SERVER_PATH' && git rev-parse --short HEAD")"
STATUS="$(ssh "$SSH_HOST" "docker ps --filter name='$CONTAINER' --format '{{.Status}}'")"
echo "  container: ${STATUS:-<none>}"
case "$STATUS" in
  Up*) : ;;
  *) echo "FAIL: container not Up"; ssh "$SSH_HOST" "docker logs '$CONTAINER' --tail 40"; exit 1 ;;
esac

# Probe the SERVED artifact from inside the VPS (localhost:port).
HTTP_CODE="$(ssh "$SSH_HOST" "curl -s -o /tmp/ss_served.html -w '%{http_code}' http://localhost:$SERVICE_PORT/ || true")"
echo "  HTTP / → $HTTP_CODE"
[ "$HTTP_CODE" = "200" ] || { echo "FAIL: served / did not return 200"; ssh "$SSH_HOST" "docker logs '$CONTAINER' --tail 40"; exit 1; }

if [ -n "$SERVED_GREP" ]; then
  if ssh "$SSH_HOST" "grep -qF '$SERVED_GREP' /tmp/ss_served.html"; then
    echo "  served marker present: '$SERVED_GREP' ✓ (served == built)"
  else
    echo "FAIL: served / does NOT contain marker '$SERVED_GREP' — old code still serving"
    exit 1
  fi
fi

echo "SUCCESS · ${CONTAINER}=${SERVER_SHA}"
