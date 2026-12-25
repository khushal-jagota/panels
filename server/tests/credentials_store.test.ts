import { DatabaseSync } from 'node:sqlite';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import Fastify from 'fastify';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { registerArea } from '../core/authority/register.ts';
import { routes } from '../connections/keys/routes.ts';
import { PlannerError } from '../core/contracts.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { fixture } from './ticket_fixture.ts';
import {
  create_credential_in_transaction,
  replace_credential_in_transaction,
} from '../connections/keys/actions.ts';
import { connection_paths } from '../connections/configuration.ts';
import { open_connector_key } from '../connections/connector/key.ts';
import { move_old_values, remove_old_key_files } from '../connections/keys/old_store.ts';
import { saved_key_resolver } from '../connections/keys/resolver.ts';
import type { CredentialMetadata, CredentialSecret } from '../connections/keys/contracts.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function private_folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'panels-credential-key-'));
  roots.push(root);
  return root;
}
interface OldKey {
  metadata: CredentialMetadata;
  associated_data_hex: string;
  nonce_hex: string;
  ciphertext_hex: string;
  secret: CredentialSecret;
}
// Risk: the update loses a saved key, or deletes the file that an older backup needs. An earlier
// server produced these encrypted values.
test('the first start moves each old value, and the old key file stays while a backup needs it', () => {
  const oracle = JSON.parse(
    readFileSync(
      join(import.meta.dirname, '../connections/keys/fixtures/python-cipher.json'),
      'utf8',
    ),
  ) as { key_hex: string; credentials: OldKey[] };
  const root = private_folder();
  const old_file = join(root, 'credential-secrets/key');
  const config = {
    db_path: join(root, 'db.sqlite'),
    old_credential_key_path: old_file,
    backup_dir: join(root, 'backups'),
  };
  const { key } = connection_paths(config.db_path);
  const database = fixture();
  const insert = (id: string, { metadata, ...old }: OldKey) =>
    database.write((tx) => {
      tx.run('INSERT INTO connection_keys VALUES(?,?,?,NULL,?,1,2)', [
        id,
        id,
        metadata.auth_kind,
        7,
      ]);
      tx.run('INSERT INTO connection_keys_to_move VALUES(?,?,?,?)', [
        id,
        Buffer.from(old.associated_data_hex, 'hex'),
        Buffer.from(old.nonce_hex, 'hex'),
        Buffer.from(old.ciphertext_hex, 'hex'),
      ]);
    });
  oracle.credentials.forEach((old, index) => insert(`old_${index}`, old));
  const waiting = () =>
    database.read((sql) => sql.all('SELECT key_id FROM connection_keys_to_move')).length;

  // Without its file nothing moves and nothing is lost.
  move_old_values(database, config, 100);
  expect(waiting()).toBe(oracle.credentials.length);
  mkdirSync(dirname(old_file), { mode: 0o700 });
  writeFileSync(old_file, Buffer.from(oracle.key_hex, 'hex'), { mode: 0o600 });
  remove_old_key_files(database, config);
  expect(existsSync(old_file)).toBe(true);

  move_old_values(database, config, 100);
  expect(waiting()).toBe(0);
  expect(statSync(key).mode & 0o777).toBe(0o600);
  expect(statSync(dirname(key)).mode & 0o777).toBe(0o700);
  oracle.credentials.forEach((old, index) => {
    const name = `old_${index}`;
    const { metadata, secret } = database.read((sql) =>
      saved_key_resolver(sql, key).resolve({ scheme: 'local', name }),
    );
    expect(secret).toEqual(old.secret);
    expect(metadata).toMatchObject({ id: name, revision: 7, created_at: 1, updated_at: 2 });
  });

  const backup = (name: string, table: string) => {
    mkdirSync(join(config.backup_dir, name), { recursive: true });
    const saved = new DatabaseSync(join(config.backup_dir, name, 'database.sqlite'));
    saved.exec(`CREATE TABLE ${table}(id)`);
    saved.close();
  };
  backup('snapshot-new', 'connection_keys');
  backup('snapshot-old', 'credentials');
  remove_old_key_files(database, config);
  expect(existsSync(old_file)).toBe(true);
  writeFileSync(join(config.backup_dir, 'snapshot-old/database.sqlite'), 'damaged');
  remove_old_key_files(database, config);
  expect(existsSync(old_file)).toBe(true);
  rmSync(join(config.backup_dir, 'snapshot-old'), { recursive: true });
  remove_old_key_files(database, config);
  expect(existsSync(dirname(old_file))).toBe(false);
});

// The provider refuses a pasted key that keeps its trailing spaces or its Bearer prefix.
test('a saved key loses the spaces and the Bearer prefix that a paste brings', () => {
  const database = fixture();
  const paths = connection_paths(join(private_folder(), 'db.sqlite'));
  const { key } = paths;
  // Risk: an agent sends a file before the first sign-in, and the home takes it for lost logins.
  const incoming = join(paths.directory, 'incoming');
  mkdirSync(incoming, { recursive: true });
  open_connector_key(database, paths, 100);
  expect(existsSync(incoming)).toBe(true);
  const options = { now: 100, key_path: key };
  const stored = (name: string) =>
    database.read(
      (sql) =>
        saved_key_resolver(sql, key).resolve({
          scheme: 'local',
          name,
        }).secret,
    );
  const bearer = database.write((tx) =>
    create_credential_in_transaction(
      tx,
      {
        reference: { scheme: 'local', name: 'pasted' },
        auth_kind: 'bearer',
        secret: { kind: 'bearer', token: '  Bearer phx_synthetic  ' },
      },
      options,
    ),
  );
  expect(stored('pasted')).toEqual({ kind: 'bearer', token: 'phx_synthetic' });
  database.write((tx) =>
    replace_credential_in_transaction(
      tx,
      bearer.id,
      { kind: 'bearer', token: 'sk_synthetic \n' },
      1,
      options,
    ),
  );
  expect(stored('pasted')).toEqual({ kind: 'bearer', token: 'sk_synthetic' });
  database.write((tx) =>
    create_credential_in_transaction(
      tx,
      {
        reference: { scheme: 'local', name: 'header' },
        auth_kind: 'header',
        secret: { kind: 'header', header_name: 'X-Api-Key', value: ' Bearer kept ' },
      },
      options,
    ),
  );
  expect(stored('header')).toEqual({
    kind: 'header',
    header_name: 'X-Api-Key',
    value: 'Bearer kept',
  });
});

test('private HTTP parsing rejects malformed bytes without secret reflection for the owner and Chief', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    PLAN_DB_PATH: join(private_folder(), 'db.sqlite'),
    PLAN_TEST_MODE: '1',
    PLAN_FAKE_NOW: '2026-11-11T10:00:00+00:00',
  });
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlannerError) reply.code(error.statusCode).send(error.toPayload());
    else reply.send(error);
  });
  registerArea(app, { prefix: '/api', routes }, { database, config, clock: buildClock(config) });
  try {
    const listed = await app.inject({ method: 'GET', url: '/api/credentials' });
    expect(listed.json().page.limit).toBe(30);
    const invalidBytes = Buffer.concat([
      Buffer.from('{"scheme":"local","name":"invalid","auth_kind":"bearer","secret":{"token":"'),
      Buffer.from([0xff]),
      Buffer.from('"}}'),
    ]);
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/credentials',
      headers: { 'content-type': 'application/json' },
      payload: invalidBytes,
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({
      error: { code: 'validation', message: 'invalid credential input', detail: {} },
    });
    const malformed = await app.inject({
      method: 'POST',
      url: '/api/credentials',
      headers: { 'content-type': 'application/json' },
      payload: '{"secret":"synthetic-private-malformed',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.body.includes('synthetic-private-malformed')).toBe(false);
    const chief_conversation_id = 'credential-parser-chief';
    database.write((tx) => {
      tx.run(
        'INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,identity_environment_variables,access,created_at) VALUES(?,?,?,?,?,?,?)',
        [chief_conversation_id, 'codex', 'model', '/synthetic-workspace', '[]', 'full', 1],
      );
      tx.run(
        'INSERT INTO agents(agent_key,conversation_id) VALUES(?,?) ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id',
        ['manager_chief', chief_conversation_id],
      );
    });
    const chief = await app.inject({
      method: 'POST',
      url: '/api/credentials',
      headers: {
        'content-type': 'application/json',
        ...launch_headers(database, chief_conversation_id),
      },
      payload: 'not-json',
    });
    expect(chief.json()).toEqual(malformed.json());
    const plaintext = await app.inject({
      method: 'POST',
      url: '/api/credentials',
      headers: { 'content-type': 'text/plain' },
      payload: JSON.stringify({
        scheme: 'local',
        name: 'plain content type',
        auth_kind: 'bearer',
        secret: { token: 'synthetic-private-valid' },
      }),
    });
    expect(plaintext.statusCode).toBe(200);
    expect(plaintext.body.includes('synthetic-private-valid')).toBe(false);
  } finally {
    await app.close();
  }
});
