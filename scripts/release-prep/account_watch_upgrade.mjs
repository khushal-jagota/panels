// Run with the candidate Node, the previous package and the candidate package.
// Only the temporary database is opened. The invented connector never contacts a service.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { InventedConnector } from "../../server/connections/testing/invented_connector.ts";

const [previous, candidate] = process.argv
  .slice(2)
  .map((p) => resolve(p, "server"));
assert(previous && candidate);
const load = (root, path) => import(pathToFileURL(join(root, path)).href);
const seed = (root) =>
  JSON.parse(readFileSync(join(root, "core/database/application_schema.json")))
    .alembicRevision;
const previousColumns = JSON.parse(
  readFileSync(join(previous, "core/database/application_schema.json")),
).statements.join("\n");
const hadOldCopies = previousColumns.includes("old_copies_on");
const hadWatchAccounts = previousColumns.includes("tested_legacy_account_id");
const root = mkdtempSync(join(tmpdir(), "account-watch-"));
const path = join(root, "data.sqlite");
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  PLAN_TEST_MODE: "1",
  REGULAR_STAFF_TEST_MODE: "1",
};
const run = (file, ...args) =>
  execFileSync(process.execPath, [file, path, ...args], {
    env,
    cwd: root,
    encoding: "utf8",
  });
const connector = new InventedConnector(() => ({
  directory: root,
  encryption_key: "fixture",
}));
const account = "notebook";
const watches = ["owner", "agent", null];

async function inspect(source, upgraded) {
  const { createDatabase } = await load(source, "core/database/index.ts");
  const { read_facts } = await load(source, "connections/permissions/data.ts");
  const { decide } = await load(
    source,
    "connections/permissions/logic/decide.ts",
  );
  const db = createDatabase(path);
  try {
    const state = db.read((sql) => {
      assert.equal(
        sql.get("SELECT version_num FROM alembic_version").version_num,
        seed(source),
      );
      const row = sql.get(
        "SELECT * FROM connection_accounts WHERE account_id=?",
        [account],
      );
      const { old_copies_on, ...settings } = row;
      assert.equal(old_copies_on, upgraded || hadOldCopies ? 0 : undefined);
      if (upgraded) {
        for (const table of [
          "chief_changes",
          "boss_chat_places",
          "boss_chat_cards",
        ])
          assert.equal(
            sql.get("SELECT count(*) AS count FROM " + table).count,
            0,
          );
      }
      const facts = read_facts(sql, account);
      for (const [tool, effect, expected] of [
        ["list_notes", "read", "run"],
        ["add_note", "write", "blocked"],
      ]) {
        assert.equal(
          decide(facts, {
            actions: [{ tool, effect }],
            input: {},
            script: null,
          }).state,
          expected,
        );
      }
      return {
        settings,
        facts,
        watches: sql
          .all("SELECT * FROM watch_scripts ORDER BY id")
          .map((row) => {
            const { legacy_account_id, tested_legacy_account_id, ...saved } =
              row;
            const migrated = upgraded && !hadWatchAccounts;
            const login = migrated
              ? "claude"
              : hadWatchAccounts
                ? null
                : undefined;
            assert.equal(legacy_account_id, login);
            assert.equal(
              tested_legacy_account_id,
              migrated && saved.tested_text == null ? null : login,
            );
            return saved;
          }),
      };
    });
    const answer = await connector.call(null, {
      method: "POST",
      path: "/v1/actions/invented.list_notes",
      body: '{"input":{}}',
      headers: { "x-oo-connector-app-id": state.settings.connector_id },
    });
    assert.equal(answer.status, 200);
    assert.equal(
      JSON.parse(answer.body).data.done,
      "/v1/actions/invented.list_notes",
    );
    assert.equal(state.watches.length, 3);
    return state;
  } finally {
    db.close();
  }
}

try {
  run(join(previous, "installation/database_main.ts"));
  const { createDatabase } = await load(previous, "core/database/index.ts");
  const login = await connector.call(null, {
    method: "POST",
    path: "/api/providers/invented/connect/custom-credential",
    headers: {},
    body: "{}",
  });
  const id = JSON.parse(login.body).id;
  assert.ok(id);
  const db = createDatabase(path);
  try {
    db.write((tx) => {
      tx.run(
        `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,connector_id,auth_type,permission,custom_base,state,created_at,updated_at)
        VALUES(?, 'invented','Notebook','invented',?,'custom_credential','custom','changes','active',1,1)`,
        [account, id],
      );
      tx.run(
        "INSERT INTO connection_tool_choices VALUES(?, 'add_note','off')",
        [account],
      );
      watches.forEach((off, i) => {
        const text = "export default async () => ({count:" + i + "})";
        tx.run(
          `INSERT INTO watch_scripts(id,actor_kind,actor_id,name,text,tested_text,every_seconds,enabled,off_by,off_at,memory,created_at)
          VALUES(?,'chief','chief',?,?,?,300,?,?,?,?,1)`,
          [
            "watch-" + i,
            "Check " + i,
            text,
            i === 0 ? null : text,
            Number(off === null),
            off,
            off ? 2 : null,
            JSON.stringify({ count: i }),
          ],
        );
      });
    });
  } finally {
    db.close();
  }
  const original = await inspect(previous, false);
  assert.deepEqual(
    original.watches.map((w) => w.off_by),
    watches,
  );
  assert.deepEqual(
    original.watches.map((w) => w.enabled),
    [0, 0, 1],
  );
  const { create_database_backup } = await load(
    candidate,
    "environments/backup/capture.ts",
  );
  const { restore_database_snapshot } = await load(
    candidate,
    "environments/backup/restore.ts",
  );
  const sha = JSON.parse(
    readFileSync(join(previous, "../manifest.json"), { encoding: "utf8" }),
  ).app_sha;
  const snapshot = await create_database_backup(
    path,
    join(root, "backup"),
    sha,
  );
  for (const phase of ["upgrade", "retry"]) {
    const result = run(
      join(candidate, "environments/updates/schema_step_main.ts"),
      "backup",
    );
    assert.deepEqual(await inspect(candidate, true), original);
    console.log(
      phase,
      result.trim(),
      "account, tool settings, old copies off and three watches verified",
    );
    if (phase === "upgrade") {
      await restore_database_snapshot(snapshot, path, {
        live_stopped: true,
        failed_update: true,
      });
      assert.deepEqual(await inspect(previous, false), original);
      console.log(
        "rollback",
        seed(previous),
        "account, tool settings and three watches verified",
      );
    }
  }
} finally {
  await connector.stop();
  rmSync(root, { recursive: true, force: true });
}
