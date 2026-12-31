import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { loadConfig, update_repository_configuration } from './config.ts';
import { with_both_setting_names } from './setting_names.ts';

test('server paths and secrets follow the settings folder across relocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'panels-server-paths-'));
  try {
    const settings = join(root, 'config.yaml');
    await writeFile(settings, 'server_root: state\ndb_path: record.db\n');
    const env = {
      REGULAR_STAFF_APNS_KEY_ID: 'key',
      REGULAR_STAFF_APNS_TEAM_ID: 'team',
      REGULAR_STAFF_APNS_BUNDLE_IDS: 'app',
    };
    const config = loadConfig(settings, env);
    const state = join(root, 'state');
    expect(config.db_path).toBe(join(state, 'record.db'));
    expect(config.old_credential_key_path).toBe(join(state, 'credential-secrets/key'));
    expect(config.apns?.key_path).toBe(join(state, 'secrets/apns-key.p8'));
    expect(config.logs_dir).toBe(join(state, 'logs'));
    expect(config.backup_dir).toBe(join(state, 'backups'));
    expect(config.dispatcher_lock_path).toBe(join(state, 'dispatcher.lock'));
    const repository = { REGULAR_STAFF_UPDATE_REPOSITORY: 'owner/repo' };
    const token = join(state, 'secrets/update-token');
    expect(update_repository_configuration(repository, state)).toEqual({
      repository: 'owner/repo',
      token_file: null,
    });
    expect(
      update_repository_configuration(
        { ...repository, REGULAR_STAFF_UPDATE_TOKEN_FILE: token },
        state,
      )?.token_file,
    ).toBeNull();
    expect(
      update_repository_configuration(
        { ...repository, REGULAR_STAFF_UPDATE_TOKEN_FILE: 'other-token' },
        state,
      )?.token_file,
    ).toBe(join(state, 'other-token'));
    await mkdir(join(state, 'secrets'), { recursive: true });
    await writeFile(token, 'configured');
    expect(update_repository_configuration(repository, state)?.token_file).toBe(token);
    expect(loadConfig(settings, {}).apns).toBeNull();
    const override = loadConfig(settings, {
      REGULAR_STAFF_DB_PATH: root + '/other/../isolated/custom.db',
    });
    expect(override.logs_dir).toBe(join(root, 'isolated/logs'));
    const legacy = loadConfig(join(root, 'absent.yaml'), {
      REGULAR_STAFF_DB_PATH: join(root, 'custom.db'),
    });
    expect(legacy.logs_dir).toBe('data/logs');
    expect(legacy.backup_dir).toBe('data/backups');
    expect(legacy.dispatcher_lock_path).toBe('data/dispatcher.lock');
    await writeFile(settings, 'server_root: state\ndb_path: nested/record.db\n');
    expect(() => loadConfig(settings, {})).toThrow('directly inside server_root');

    // Older programs and the service files of people know the old names of our settings.
    const both = (port: string) => ({ PLAN_PORT: port, REGULAR_STAFF_PORT: port });
    const taken = (environment: NodeJS.ProcessEnv) => {
      const { REGULAR_STAFF_SETTINGS_STAMP: _stamp, ...settings } =
        with_both_setting_names(environment);
      return settings;
    };
    expect(taken({ PLAN_PORT: '1', PANELS_WRITE_ID: 'w', PANELS_OTHER: 'o', HOME: 'h' })).toEqual({
      ...both('1'),
      PANELS_WRITE_ID: 'w',
      REGULAR_STAFF_WRITE_ID: 'w',
      PANELS_OTHER: 'o',
      HOME: 'h',
    });
    expect(taken({ PLAN_PORT: '1', REGULAR_STAFF_PORT: '2' })).toEqual(both('2'));
    // After one of our programs wrote both, the name that somebody changed or removed counts.
    const written: NodeJS.ProcessEnv = with_both_setting_names({ PLAN_PORT: '1' });
    expect(with_both_setting_names(written)).toEqual(written);
    for (const name of ['PLAN_PORT', 'REGULAR_STAFF_PORT']) {
      expect(taken({ ...written, [name]: '2' })).toEqual(both('2'));
      const { [name]: _removed, ...rest } = written;
      expect(taken(rest)).toEqual({});
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
