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
import { connection_paths } from '../connections/vault.ts';
import { SavedKeys } from '../connections/keys/index.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';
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
  const saved_keys = new SavedKeys(database, config, () => 100);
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
  saved_keys.move_old_values();
  expect(waiting()).toBe(oracle.credentials.length);
  // Risk: a new password takes the place of the old one, and the old username is lost with it.
  saved_keys.replace_value('old_2', { name: 'password', value: 'newer' }, 7);
  expect(waiting()).toBe(oracle.credentials.length);
  expect(saved_keys.get('old_2')).toBeNull();
  mkdirSync(dirname(old_file), { mode: 0o700 });
  writeFileSync(old_file, Buffer.from(oracle.key_hex, 'hex'), { mode: 0o600 });
  saved_keys.remove_old_key_files();
  expect(existsSync(old_file)).toBe(true);

  saved_keys.move_old_values();
  expect(waiting()).toBe(0);
  expect(statSync(key).mode & 0o777).toBe(0o600);
  expect(statSync(dirname(key)).mode & 0o777).toBe(0o700);
  oracle.credentials.forEach((old, index) => {
    const name = `old_${index}`;
    const { metadata, secret } = saved_keys.resolve({ scheme: 'local', name });
    const replaced = index === 2;
    expect(secret).toEqual({ ...old.secret, ...(replaced && { password: 'newer' }) });
    expect(metadata).toMatchObject({
      ...{ id: name, created_at: 1 },
      ...(replaced ? { revision: 8, updated_at: 100 } : { revision: 7, updated_at: 2 }),
    });
  });

  const backup = (name: string, table: string) => {
    mkdirSync(join(config.backup_dir, name), { recursive: true });
    const saved = new DatabaseSync(join(config.backup_dir, name, 'database.sqlite'));
    saved.exec(`CREATE TABLE ${table}(id)`);
    saved.close();
  };
  const old_setting = join(root, 'secrets/voice');
  mkdirSync(dirname(old_setting));
  writeFileSync(old_setting, 'synthetic');
  saved_keys.move_in('voice', 'synthetic', old_setting);
  backup('snapshot-new', 'connection_keys');
  backup('snapshot-old', 'credentials');
  saved_keys.remove_old_key_files();
  expect(existsSync(old_file) && existsSync(old_setting)).toBe(true);
  writeFileSync(join(config.backup_dir, 'snapshot-old/database.sqlite'), 'damaged');
  saved_keys.remove_old_key_files();
  expect(existsSync(old_file)).toBe(true);
  rmSync(join(config.backup_dir, 'snapshot-old'), { recursive: true });
  saved_keys.remove_old_key_files();
  expect(existsSync(dirname(old_file)) || existsSync(old_setting)).toBe(false);
});

// Risks: the provider refuses a pasted key that keeps its trailing spaces or its Bearer prefix. The
// first write of any kind makes the home think that its logins are lost. A key that the User removed
// comes back from an old setting. A script gets a key that only the home can read.
test('a saved key loses what a paste brings, and only a real loss counts as one', () => {
  const database = fixture();
  const db_path = join(private_folder(), 'db.sqlite');
  const { directory, key } = connection_paths(db_path);
  const saved_keys = saved_keys_at(database, db_path);
  // An agent sends a file for a tool before the first key and the first sign-in.
  const incoming = join(directory, 'incoming');
  mkdirSync(incoming, { recursive: true });
  const { id } = saved_keys.save({
    reference: { scheme: 'local', name: 'pasted' },
    auth_kind: 'bearer',
    secret: { kind: 'bearer', token: '  Bearer phx_synthetic  ' },
  });
  expect(existsSync(incoming)).toBe(true);
  expect(saved_keys.get('pasted')).toEqual({ kind: 'bearer', token: 'phx_synthetic' });
  saved_keys.replace_value(id, { name: 'token', value: 'sk_synthetic \n' }, 1);
  expect(saved_keys.get('pasted')).toEqual({ kind: 'bearer', token: 'sk_synthetic' });
  saved_keys.save({
    reference: { scheme: 'local', name: 'header' },
    auth_kind: 'header',
    secret: { kind: 'header', header_name: 'X-Api-Key', value: ' Bearer kept ' },
  });
  expect(saved_keys.get('header')).toEqual({
    kind: 'header',
    header_name: 'X-Api-Key',
    value: 'Bearer kept',
  });

  // A setting of only spaces is no key, and a move of it would stop the start of the home.
  const spaces = {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: db_path,
    REGULAR_STAFF_GROQ_API_KEY: ' ',
  };
  expect(loadConfig(undefined, spaces).voice_transcription_api_key).toBeNull();
  saved_keys.move_in('from a setting', 'old_synthetic', join(directory, 'none'));
  expect(saved_keys.get('from a setting')).toEqual({ kind: 'bearer', token: 'old_synthetic' });
  saved_keys.remove(saved_keys.resolve({ scheme: 'local', name: 'from a setting' }).metadata.id);
  saved_keys.move_in('from a setting', 'old_synthetic', join(directory, 'none'));
  expect(saved_keys.get('from a setting')).toBeNull();

  // A key of the home gives its value to no script, also not under another name.
  const home_key = 'The Boss in Slack';
  saved_keys.set(home_key, { kind: 'bearer', token: 'first_synthetic' });
  const fields = { kind: 'fields', fields: { bot_token: 'a', app_token: 'b' } } as const;
  saved_keys.set(home_key, fields);
  expect(saved_keys.get(home_key)).toEqual(fields);
  expect(() => saved_keys.resolve({ scheme: 'local', name: home_key })).toThrow('Only the home');
  const listed = saved_keys.list(10, 0).credentials.find((key) => key.reference.name === home_key)!;
  expect(() => saved_keys.rename(listed.id, 'free', listed.revision)).toThrow('keeps its name');
  saved_keys.set(home_key, null);
  expect(saved_keys.get(home_key)).toBeNull();

  // The key file is gone. The next write makes a new one, and the logins that nothing opens go aside.
  writeFileSync(join(directory, 'connect.sqlite'), 'logins');
  rmSync(key);
  expect(saved_keys.get('pasted')).toBeNull();
  saved_keys.replace_value(id, { name: 'token', value: 'third_synthetic' }, 2);
  expect(saved_keys.get('pasted')).toEqual({ kind: 'bearer', token: 'third_synthetic' });
  expect(existsSync(join(directory + '.no-key', 'connect.sqlite'))).toBe(true);
});

test('private HTTP parsing rejects malformed bytes without secret reflection for the owner and Chief', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: join(private_folder(), 'db.sqlite'),
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_FAKE_NOW: '2026-11-11T10:00:00+00:00',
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
