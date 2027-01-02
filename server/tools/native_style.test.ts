import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { goes_around_connections, native_style_findings, server_diff } from './native_style.ts';

test('added imports and helper definitions fail while shared owners and service timers pass', () => {
  const fake_name = 'ValueError';
  const retired_name = 'PydanticSerializationError';
  const diff = `+++ b/server/example.ts
@@ -1 +4,22 @@
-import old from 'koffi';
+import ffi from 'koffi';
+} from '../core/python_repr.ts';
+export { python_string_repr } from './other.ts';
+function retry_flock(fd: number) { return flock(fd, 'exclusive'); }
+const bounded = (task: Promise<void>) => task;
+import { python_truth } from './other.ts';
+function python_sum(values: number[]) { return 0; }
+} from '../core/python_repr_unicode.ts';
+this.name = '${fake_name}';
+if (error.name === '${fake_name}') throw error;
+throw Object.assign(new Error('bad'), { name: '${fake_name}' });
+import { pure_posix_path } from '../core/python_path.ts';
+import { strip } from '../core/whitespace.ts';
+import { integer_text } from '../core/python_integer.ts';
+import { ValueError, KeyError, PydanticSerializationError, CalledProcessError } from './old.ts';
+class KeyError extends Error {}
+this.name = '${retired_name}';
+import { JsonNumber, stringify_python_json } from '../core/http/numeric_json.ts';
+class PlannerError extends Error {}
+const note = "import ffi from 'koffi'; function flock() {}";
+function serve() { setTimeout(notify, 10); return Promise.race(tasks); }
+// function deadline() {}
+++ b/server/executor/example.ts
@@ -0,0 +1,3 @@
+import { pure_posix_path } from '../core/python_path.ts';
+import { strip } from '../core/whitespace.ts';
+import { integer_text } from '../core/python_integer.ts';
+++ b/server/execution_identity.ts
@@ -0,0 +1,1 @@
+import { strip } from './core/whitespace.ts';
+++ b/server/github/example.ts
@@ -0,0 +1,14 @@
+import { ConnectorClient } from '../connections/connector/client.ts';
+} from '../connections/accounts/data.ts';
+  tx.run('DELETE FROM connection_tool_choices');
+import type { Vault } from '../connections/vault.ts';
+import { read_metadata } from '../connections/keys/data.ts';
+  sql.all("SELECT * FROM connection_accounts");
+import { connection_cards } from '../connections/cards/data.ts';
+import type { Permit } from '../connections/permissions/index.ts';
+import { PrivateTexts } from '../connections/private_texts.ts';
+const { AccountStore } = await import('../connections/accounts/index.ts');
+import { secrets_for_a_new_home } from '../connections/home_files.ts';
+import { createConnectorRuntime } from '@oomol-lab/open-connector';
+  sql.all('SELECT * FROM tickets t, connection_accounts a');
+import { SavedKeys } from '../connections/keys/index.ts';
+++ b/server/connections/cards/example.ts
@@ -0,0 +1,1 @@
+import { ConnectorClient } from '../connector/client.ts';
+++ b/server/connections/accounts/example.ts
@@ -0,0 +1,1 @@
+import { ConnectorClient } from '../connector/client.ts';
+++ b/server/tickets/example_routes.ts
@@ -4,1 +4,6 @@
     // Short read: one row by its key.
+    return services.database.read((sql) => row(sql));
+    return services.database.read((sql) => rows(sql));
+    // Short read:
+    const all = database.read(rows);
+    const one = database.read(row); // Short read: one row by its key.
+++ b/server/resource_versions/registry.ts
@@ -20,0 +20,2 @@
+  new ExampleResources(),
+  new KeyResources(), // Short read: one row by its key.
+++ b/server/tickets/example.ts
@@ -0,0 +1,5 @@
+  const ids = database.read(rows);
+import type { Kind } from '../things/index.ts';
+import { lines } from '../things/record/data.ts';
+  sql.all('SELECT thing_id FROM thing_state');
+  sql.all('SELECT line_id FROM thing_lines');
+++ b/server/things/example.ts
@@ -0,0 +1,2 @@
+import { lines } from '../things/record/data.ts';
+  sql.all('SELECT line_id FROM thing_lines');
+++ b/server/core/locks/flock.ts
@@ -0,0 +1,2 @@
+import ffi from 'koffi';
+function retry_flock() {}
`;
  expect(native_style_findings(diff).map(({ path, line }) => [path, line])).toEqual([
    ...Array.from({ length: 17 }, (_, index) => ['server/example.ts', index + 4]),
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((line) => [
      'server/github/example.ts',
      line,
    ]),
    ['server/connections/cards/example.ts', 1],
    ['server/tickets/example_routes.ts', 6],
    ['server/tickets/example_routes.ts', 8],
    ['server/resource_versions/registry.ts', 20],
    ['server/tickets/example.ts', 3],
    ['server/tickets/example.ts', 5],
  ]);

  // The diff shows only new lines. Nothing in the whole server goes around Connections.
  const root = join(import.meta.dirname, '../..');
  const files = execFileSync('git', ['ls-files', 'server/*.ts'], { cwd: root, encoding: 'utf8' })
    .trim()
    .split('\n');
  const around = files.flatMap((path) =>
    readFileSync(join(root, path), 'utf8')
      .split('\n')
      .filter((text) =>
        goes_around_connections(
          path,
          text,
          /^\s*(?:import\b|export\s*[{*]|\}\s*from\b)/.test(text),
        ),
      )
      .map((text) => `${path}: ${text.trim()}`),
  );
  expect(around).toEqual([]);

  // A direct read of compressed detail loses the output in chat and memory.
  const direct =
    /jsonb?_extract\s*\([^,]+,\s*['"]\$\."?detail\b|->>?\s*['"](?:\$\.)?"?detail\b|JSON\.parse\(\s*(?:\w+\.)?payload\s*\)\s*\.detail\b/i;
  expect(direct.test("json_extract(f.payload,'$.detail')")).toBe(true);
  const bypass = files.filter((path) => {
    if (path.endsWith('.test.ts')) return false;
    const source = readFileSync(join(root, path), 'utf8');
    return /\bconversation_events\b/i.test(source) && direct.test(source);
  });
  expect(bypass).toEqual([]);
});

test('reads a server diff larger than the 1 MiB child-process default', () => {
  const root = mkdtempSync(join(tmpdir(), 'native-style-diff-'));
  try {
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
        {
          cwd: root,
        },
      );
    git('init', '--quiet');
    mkdirSync(join(root, 'server'));
    writeFileSync(join(root, 'server/large.ts'), '');
    git('add', '.');
    git('commit', '--quiet', '-m', 'base');
    writeFileSync(join(root, 'server/large.ts'), 'export const line = 0;\n'.repeat(80_000));
    const diff = server_diff('HEAD', root);
    expect(Buffer.byteLength(diff)).toBeGreaterThan(1024 * 1024);
    expect(native_style_findings(diff)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a fixed account can override the selected model account only in a fixture', () => {
  const diff = `+++ b/server/run.ts
@@ -0,0 +1,2 @@
+start({ account_id: 'acc_fixed' });
+start({ account_id: choice.account_id });
+++ b/server/run.test.ts
@@ -0,0 +1 @@
+start({ account_id: 'acc_fixture' });`;
  expect(native_style_findings(diff)).toMatchObject([{ path: 'server/run.ts', line: 1 }]);
});
