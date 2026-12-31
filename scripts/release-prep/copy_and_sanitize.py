"""Copy live read-only (SQLite online backup + conversation files), then make the copy harmless.
Usage: python3 -I copy_and_sanitize.py REHEARSAL_ROOT EVIDENCE_JSON SOURCE"""
import hashlib, json, os, sqlite3, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from private_backup import backup, check_capacity, copy_files, remove_unfinished_copies, watch_copy

os.umask(0o077)
root, evidence = sys.argv[1:3]
base = Path(__file__).resolve().parents[2] / '.release-checks'
LIVE = "/home/vps/Deployments/Panels/current/data"
remove_unfinished_copies(base)
if len(sys.argv) == 3 and Path(evidence) == Path(root) / 'copy-evidence.json' and Path(root).is_dir():
    # The measurement harness creates its empty root and names its report in advance.
    target = Path(root).resolve()
    if target.is_relative_to(Path(LIVE)) and not target.is_relative_to(base.parent):
        raise ValueError('The measurement needs a private destination')
    check_capacity(target)
else:
    if [line.split(':')[0].strip() for line in Path('/proc/net/dev').read_text().splitlines()[2:]] != ['lo']:
        raise RuntimeError('Use a private network namespace')
    root, evidence, source = sys.argv[1:]
    if source != '--live':
        if Path(source).resolve(strict=True) != Path(source) or Path(source).parent != base:
            raise ValueError('Expected a private fixture or --live')
        LIVE = source
    if (Path(root).parent != base or base.resolve() != base or base.stat().st_mode & 0o077
            or Path(root).resolve() != Path(root) or Path(evidence).parent != Path(root)):
        raise ValueError('Use a new private root and report inside .release-checks')
    check_capacity(base)
    os.mkdir(root, mode=0o700)
data = os.path.join(root, "data")
os.makedirs(data, mode=0o700)
finish_copy = watch_copy(Path(data).resolve(), base)
copy = os.path.join(data, "planner.db")

started = time.perf_counter()
backup(Path(LIVE) / 'planner.db', Path(copy))
dst = sqlite3.connect(copy)
dst.execute('PRAGMA secure_delete=ON')
backup_seconds = time.perf_counter() - started

started = time.perf_counter()
(Path(data) / 'files').mkdir()
copy_files(Path(LIVE) / 'files/conversations', Path(data) / 'files/conversations')
check_capacity(Path(root))
files_seconds = time.perf_counter() - started

started = time.perf_counter()
side = Path(copy + ".vps-metrics.sqlite3")
backup(Path(LIVE) / side.name, side)
side_dst = sqlite3.connect(side)
sidecar_tables = [r[0] for r in side_dst.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
side_dst.close()
sidecar_seconds = time.perf_counter() - started

# Recovery starts even with dispatch off, so no old command or held prompt can be eligible when
# the private home first opens.
# A release before ts_20270205_messages holds its messages in three tables.
tables = {r[0] for r in dst.execute("SELECT name FROM sqlite_master WHERE type='table'")}
SANITIZE = ([
    ("message_commands", "DELETE FROM message_commands"),
    ("messages", "DELETE FROM messages WHERE state IN ('waiting','sending','uncertain')"),
] if "messages" in tables else [
    ("recipient_delivery_commands", "DELETE FROM recipient_delivery_commands"),
    ("recipient_deliveries", "DELETE FROM recipient_deliveries"),
    ("conversation_held_prompts", "DELETE FROM conversation_held_prompts"),
]) + [
    ("manager_schedules", "DELETE FROM manager_schedules"),
    ("conversation_native_timer_slots", "DELETE FROM conversation_native_timer_slots"),
    ("executor_commands", "DELETE FROM executor_commands"),
    ("executor_child_assignments", "DELETE FROM executor_child_assignments"),
    ("machine_runs", "DELETE FROM machine_runs"),
    ("measure_sources", "UPDATE measure_sources SET enabled=0 WHERE enabled=1"),
    ("dangerous_mode", "UPDATE dangerous_mode SET enabled=0 WHERE enabled=1"),
    *([("agent_access", "DELETE FROM agent_access")] if "agent_access" in tables else []),
    ("notification_live_activity_events", "DELETE FROM notification_live_activity_events"),
    ("conversation_child_custody", "DELETE FROM conversation_child_custody"),
    ("conversation_background_tasks", "DELETE FROM conversation_background_tasks"),
    ("notification_push_subscriptions", "DELETE FROM notification_push_subscriptions"),
    ("notification_apns_deliveries", "DELETE FROM notification_apns_deliveries"),
    ("notification_live_activities", "DELETE FROM notification_live_activities"),
    ("notification_deliveries", "DELETE FROM notification_deliveries"),
    ("notification_web_push_identity", "DELETE FROM notification_web_push_identity"),
    ("notification_apns_devices", "DELETE FROM notification_apns_devices"),
    # Keep the credential rows so a table rebuild can be checked row by row; their secret bytes
    # are random and the copy has no key.
    *([
        ("connection_dangerous_mode", "UPDATE connection_dangerous_mode SET enabled=0 WHERE enabled=1"),
        ("connection_key_values", "UPDATE connection_key_values SET sealed=hex(randomblob(length(sealed)/2))"),
        ("connection_keys_to_move", "UPDATE connection_keys_to_move SET ciphertext=randomblob(length(ciphertext)), nonce=randomblob(length(nonce)), encryption_context=randomblob(length(encryption_context))"),
        ("connection_key_request_delivery_attempts", "DELETE FROM connection_key_request_delivery_attempts"),
        ("connection_key_requests", "DELETE FROM connection_key_requests"),
    ] if "connection_keys" in tables else [
        # A release before ts_20270213_connection_keys holds its keys in the old store.
        ("credentials", "UPDATE credentials SET ciphertext=randomblob(length(ciphertext)), nonce=randomblob(length(nonce)), encryption_context=randomblob(length(encryption_context))"),
        ("credential_request_delivery_attempts", "DELETE FROM credential_request_delivery_attempts"),
        ("credential_requests", "DELETE FROM credential_requests"),
    ]),
    *([
        ("connection_card_delivery_attempts", "DELETE FROM connection_card_delivery_attempts"),
        ("connection_cards", "DELETE FROM connection_cards"),
        ("connection_accounts", "UPDATE connection_accounts SET sealed_setup=NULL"),
        ("connection_store", "DELETE FROM connection_store"),
    ] if "connection_keys" in tables else []),
    ("agent_launch_tokens", "DELETE FROM agent_launch_tokens"),
    ("machine_executor_credentials", "DELETE FROM machine_executor_credentials"),
    ("deploy_interruption_deliveries", "DELETE FROM deploy_interruption_deliveries"),
    ("deploy_interruptions_closed", "UPDATE deploy_interruptions SET recovery_state='closed' WHERE recovery_state='awaiting_action'"),
]
presence = "machine_presence" if "machine_presence" in tables else "mac_executor_presence"
SANITIZE.append((presence, f"DELETE FROM {presence}"))
removed = {}
with dst:
    for name, sql in SANITIZE:
        removed[name] = dst.execute(sql).rowcount
credential_rows = dst.execute(
    "SELECT k.key_id,k.name,k.auth_kind,k.revision,k.created_at,k.updated_at,v.name,v.sealed FROM connection_keys k LEFT JOIN connection_key_values v USING(key_id) ORDER BY k.key_id,v.name"
    if "connection_keys" in tables else
    "SELECT id,scheme,name,auth_kind,encryption_version,hex(encryption_context),hex(nonce),hex(ciphertext),revision,created_at,updated_at FROM credentials ORDER BY id").fetchall()
credential_fingerprint = hashlib.sha256(json.dumps(credential_rows).encode()).hexdigest()
fk = dst.execute("PRAGMA foreign_key_check").fetchall()
schema = dst.execute("SELECT version_num FROM alembic_version").fetchall()
if fk:
    raise RuntimeError("The sanitized copy has foreign key violations")
dst.execute("PRAGMA wal_checkpoint(TRUNCATE)")
dst.close()

out = {
    "backup_seconds": backup_seconds,
    "conversation_files_seconds": files_seconds,
    "database_bytes": os.path.getsize(copy),
    "sidecar_seconds": sidecar_seconds,
    "sidecar_bytes": os.path.getsize(copy + ".vps-metrics.sqlite3"),
    "sidecar_tables_before": sidecar_tables,
    "sanitized_rows": removed,
    "credential_rows": len(credential_rows),
    "credential_fingerprint": credential_fingerprint,
    "foreign_key_violations": len(fk),
    "schema_before": [r[0] for r in schema],
}
with open(evidence, "x") as report:
    json.dump(out, report, indent=1)
finish_copy()
print(json.dumps(out, indent=1))
