#!/bin/bash
# Throwaway. build.sh A|B|S home|machine. A: this work. B: this work and one more commit. S: staging without this work.
set -euo pipefail; umask 077
V=$1; PART=$2; OUT="$RUNNER_TEMP/out"; SRC="$RUNNER_TEMP/src"; mkdir -p "$OUT"
git clone -q "$GITHUB_WORKSPACE" "$SRC"; cd "$SRC"
if [ $V = S ]; then git -C "$GITHUB_WORKSPACE" fetch -q origin "$(cat "$GITHUB_WORKSPACE/proof/staging.sha")"; git fetch -q "$GITHUB_WORKSPACE" FETCH_HEAD 2>/dev/null || true; git -C "$GITHUB_WORKSPACE" branch -f staging-base "$(cat "$GITHUB_WORKSPACE/proof/staging.sha")"; git fetch -q "$GITHUB_WORKSPACE" staging-base; git checkout -q FETCH_HEAD; fi
if [ $V = B ]; then echo '// The second release of the proof.' >> server/executor/machine/run.ts; GIT_AUTHOR_DATE='2026-12-26T12:00:00Z' GIT_COMMITTER_DATE='2026-12-26T12:00:00Z' git -c user.name=proof -c user.email=proof@example.invalid commit -qam 'Second release'; fi
SHA=$(git rev-parse HEAD); echo "$V $SHA"
export GIT_CONFIG_COUNT=0
p="$RUNNER_TEMP/private"; mkdir -p "$p"/{home/.codex,home/.claude,config,cache,data,logs,backups,workspace,scratch,runtime,tmp}; printf '{}\n' > "$p/config.yaml"
scripts/dev npm --prefix server ci >/dev/null 2>&1 || npm --prefix server ci
run() { env -i PATH="$PATH" LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 GITHUB_ACTIONS=true GITHUB_WORKSPACE="$SRC" GITHUB_REPOSITORY="$GITHUB_REPOSITORY" GITHUB_SHA="$SHA" GITHUB_REF="$GITHUB_REF" GITHUB_EVENT_NAME="$GITHUB_EVENT_NAME" GITHUB_EVENT_PATH="$GITHUB_EVENT_PATH" GITHUB_WORKFLOW_REF="$GITHUB_WORKFLOW_REF" GITHUB_RUN_ID="$GITHUB_RUN_ID" GITHUB_RUN_ATTEMPT="$GITHUB_RUN_ATTEMPT" \
  PUBLICATION_ROOT="$p" HOME="$p/home" CODEX_HOME="$p/home/.codex" CLAUDE_CONFIG_DIR="$p/home/.claude" XDG_CONFIG_HOME="$p/config" XDG_CACHE_HOME="$p/cache" XDG_DATA_HOME="$p/data" XDG_STATE_HOME="$p/data" XDG_RUNTIME_DIR="$p/runtime" TMPDIR="$p/tmp" TMP="$p/tmp" TEMP="$p/tmp" npm_config_cache="$p/cache/npm" HOMEBREW_NO_AUTO_UPDATE=1 \
  PLAN_CONFIG_PATH="$p/config.yaml" PLAN_DB_PATH="$p/data/planner.sqlite" PLAN_APP_ROOT="$p/app" PLAN_DATA_DIR="$p/data" PLAN_LOGS_DIR="$p/logs" PLAN_BACKUP_DIR="$p/backups" PLAN_WORKSPACE_ROOT="$p/workspace" PLAN_TICKET_SCRATCH_ROOT="$p/scratch" PLAN_TICKET_SCRATCH_DATABASE="$p/data/planner.sqlite" PLAN_CREDENTIAL_KEY_PATH="$p/data/key" PLAN_DISPATCHER_LOCK_PATH="$p/runtime/dispatcher.lock" PLAN_SERVER_CONTROL_SOCKET="$p/runtime/control.sock" PLAN_SERVER_LIFECYCLE_LEASE_PATH="$p/runtime/lifecycle.lock" PLAN_SERVER_URL=http://127.0.0.1:0 PLAN_DISPATCH_ENABLED=false PLAN_TEST_MODE=0 "$@"; }
if [ $PART = home ]; then
  if [ "${SPOIL:-}" ]; then # a changed or an unsigned program must stop the build
    printf 'x' >> server/environments/release/mac_start_program.zip; git -c user.name=p -c user.email=p@example.invalid commit -qam spoiled; SHA=$(git rev-parse HEAD)
    if run node server/environments/release/mac_home_main.ts --source "$SRC" --revision "$SHA" --output "$OUT/x" --public-cli-entrypoint server/cli/main.ts > "$OUT/spoil-checksum.txt" 2>&1; then echo 'BUILD WENT ON'; exit 1; fi; tail -5 "$OUT/spoil-checksum.txt"; ls "$OUT/x" 2>/dev/null || true
    D="$RUNNER_TEMP/d"; mkdir "$D"; git checkout -q HEAD~1; ditto -x -k server/environments/release/mac_start_program.zip "$D"; codesign --force --sign - --identifier com.panels.executor.typescript.app "$D/Panels TypeScript.app"; ditto -c -k --keepParent "$D/Panels TypeScript.app" server/environments/release/mac_start_program.zip
    N=$(shasum -a 256 server/environments/release/mac_start_program.zip | cut -d' ' -f1); sed -i '' "s/[0-9a-f]\{64\}/$N/" server/environments/release/mac_start_program.ts; git -c user.name=p -c user.email=p@example.invalid commit -qam unsigned; SHA=$(git rev-parse HEAD)
    if run node server/environments/release/mac_home_main.ts --source "$SRC" --revision "$SHA" --output "$OUT/y" --public-cli-entrypoint server/cli/main.ts > "$OUT/spoil-signature.txt" 2>&1; then echo 'BUILD WENT ON'; exit 1; fi; tail -5 "$OUT/spoil-signature.txt"; ls "$OUT/y" 2>/dev/null || true; exit 0
  fi
  run node server/environments/release/mac_home_main.ts --source "$SRC" --revision "$SHA" --output "$OUT/home" --public-cli-entrypoint server/cli/main.ts > "$RUNNER_TEMP/build.log" 2>&1 || { tail -80 "$RUNNER_TEMP/build.log"; exit 1; }
  mkdir "$OUT/keep"; mv "$OUT/home/panels-app.tar.gz" "$OUT/home/"*.json "$OUT/keep/"; rm -rf "$OUT/home"
else
  L="$RUNNER_TEMP/launcher"; mkdir "$L"; ditto -x -k "$GITHUB_WORKSPACE/server/environments/release/mac_start_program.zip" "$L"
  N=$(node -p 'const p=require("node:path");p.dirname(p.dirname(require("node:fs").realpathSync(process.execPath)))')
  run node server/executor/machine/packaging/publication_main.ts --source "$SRC" --revision "$SHA" --node-distribution "$N" --output "$OUT/machine" --launcher-app "$L/Panels TypeScript.app" --run-id "$GITHUB_RUN_ID" --run-attempt "$GITHUB_RUN_ATTEMPT" > "$RUNNER_TEMP/build.log" 2>&1 || { tail -80 "$RUNNER_TEMP/build.log"; exit 1; }
  mkdir "$OUT/keep"; mv "$OUT/machine/panels-mac-runtime.tar.gz" "$OUT/machine/mac-runtime-publication.json" "$OUT/keep/"; rm -rf "$OUT/machine"
fi
ls -la "$OUT/keep"
