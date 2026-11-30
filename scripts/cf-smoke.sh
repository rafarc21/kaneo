#!/usr/bin/env bash
# Smoke test for the Workers spike: sign-up, sign-in, workspace, project, task, list.
set -euo pipefail

BASE="${KANEO_SMOKE_BASE:-http://localhost:8787}"
JAR="$(mktemp)"
EMAIL="spike-$(date +%s)@example.com"
PASSWORD="spike-password-123"
ORIGIN="${KANEO_SMOKE_ORIGIN:-http://localhost:8787}"
trap 'rm -f "$JAR"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

echo "== sign-up =="
curl -sS -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/sign-up/email" \
  -H 'content-type: application/json' \
  -H "Origin: $ORIGIN" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\",\"name\":\"Spike User\"}" \
  | tee /dev/stderr | grep -q '"user"' || fail "sign-up"
ok sign-up

echo "== sign-in =="
curl -sS -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/sign-in/email" \
  -H 'content-type: application/json' \
  -H "Origin: $ORIGIN" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
  | grep -q '"user"' || fail "sign-in"
ok sign-in

echo "== create workspace =="
WS_SLUG="spike-$(date +%s)"
WORKSPACE=$(curl -sS -c "$JAR" -b "$JAR" -X POST "$BASE/api/auth/organization/create" \
  -H 'content-type: application/json' \
  -H "Origin: $ORIGIN" \
  -d "{\"name\":\"Spike Workspace\",\"slug\":\"$WS_SLUG\"}")
echo "$WORKSPACE"
WS_ID=$(echo "$WORKSPACE" | jq -r '.id // empty')
[ -n "$WS_ID" ] || fail "create workspace (no id)"
ok "workspace $WS_ID"

echo "== create project =="
PROJECT=$(curl -sS -c "$JAR" -b "$JAR" -X POST "$BASE/api/project" \
  -H 'content-type: application/json' \
  -H "Origin: $ORIGIN" \
  -d "{\"name\":\"Spike Project\",\"workspaceId\":\"$WS_ID\",\"icon\":\"🚀\",\"slug\":\"SPK\"}")
echo "$PROJECT"
PROJECT_ID=$(echo "$PROJECT" | jq -r '.id // empty')
[ -n "$PROJECT_ID" ] || fail "create project (no id)"
ok "project $PROJECT_ID"

echo "== create task =="
TASK=$(curl -sS -c "$JAR" -b "$JAR" -X POST "$BASE/api/task/$PROJECT_ID" \
  -H 'content-type: application/json' \
  -H "Origin: $ORIGIN" \
  -d '{"title":"Spike task","description":"created by cf-smoke","priority":"low","status":"to-do"}')
echo "$TASK"
TASK_ID=$(echo "$TASK" | jq -r '.id // empty')
[ -n "$TASK_ID" ] || fail "create task (no id)"
ok "task $TASK_ID"

echo "== list tasks =="
BOARD=$(curl -sS -c "$JAR" -b "$JAR" "$BASE/api/task/tasks/$PROJECT_ID")
echo "$BOARD"
echo "$BOARD" | jq -e --arg id "$TASK_ID" '[.. | objects | select(.id? == $id)] | length > 0' >/dev/null \
  || fail "list tasks (task not in board)"
ok "list tasks"

echo "== concurrent burst =="
for i in $(seq 1 10); do
  ( curl -sS -c "$JAR" -b "$JAR" -o /dev/null -w "%{http_code}\n" "$BASE/api/task/tasks/$PROJECT_ID" ) &
done > /tmp/cf-burst-codes.txt
wait
grep -vq '^200$' /tmp/cf-burst-codes.txt && fail "concurrent burst (non-200: $(tr '\n' ' ' < /tmp/cf-burst-codes.txt))"
ok "concurrent burst (10x200)"

echo "SMOKE PASSED"
