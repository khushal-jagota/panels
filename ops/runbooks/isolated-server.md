# Run an isolated server with an explicit workspace

Use this to run a second Regular Staff server on one machine with its own state and its
own default workspace for new agent conversations. The design is in
[docs/environments.md](../../docs/environments.md). Worktree setup for agents is in
the root `AGENTS.md`.

## 1. Choose paths and a port

Use separate absolute paths for the server's state and its workspace. Create the
workspace before startup. Select an available local port. Start from a shell without
inherited Regular Staff settings.

`PLAN_WORKSPACE_ROOT` (YAML key `workspace_root`, the environment value wins) sets the
default workspace.

## 2. Start the server

```sh
mkdir -p /absolute/path/to/isolated-state /absolute/path/to/isolated-workspace
PLAN_DB_PATH=/absolute/path/to/isolated-state/planning.db \
PLAN_LOGS_DIR=/absolute/path/to/isolated-state/logs \
PLAN_BACKUP_DIR=/absolute/path/to/isolated-state/backups \
PLAN_DISPATCHER_LOCK_PATH=/absolute/path/to/isolated-state/dispatcher.lock \
PLAN_SERVER_CONTROL_SOCKET=/absolute/path/to/isolated-state/server-control.sock \
PLAN_SERVER_LIFECYCLE_LEASE_PATH=/absolute/path/to/isolated-state/server-lifecycle.lock \
PLAN_WORKSPACE_ROOT=/absolute/path/to/isolated-workspace \
PLAN_PORT=8877 PLAN_DISPATCH_ENABLED=false panels serve
```

## 3. Existing conversations

Existing conversations keep their recorded workspace through resume. After a
configuration change, reset a conversation to use the new root on its next message.

## 4. Stop

Stop the server when the work that needed it is finished.
