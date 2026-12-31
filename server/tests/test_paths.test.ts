import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createDatabase, createReadAccess } from '../core/database/index.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import {
  agent_resolve_from_sql,
  configure_conversation_start,
  manager_home_folder,
} from '../runtime/conversation_start.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
import { privateEnvironment } from '../../tests/e2e/support/server.ts';
import { clean_test_environment, PROVIDER_HOME_NAMES } from './clean_environment.ts';

test('ambient non-temp database paths cannot open a database or resolve a home', () => {
  const path = `/panels-test-missing-${randomUUID()}/planner.db`;
  vi.stubEnv('REGULAR_STAFF_DB_PATH', path);
  const database = {} as Database;
  const refusal = /Tests can only use databases/;
  try {
    expect(() =>
      agent_resolve_from_sql({} as ReadSql, null, { db_path: path, workspace_root: null }),
    ).toThrow(refusal);
    expect(() => createDatabase(process.env.REGULAR_STAFF_DB_PATH!)).toThrow(refusal);
    expect(() => createReadAccess(process.env.REGULAR_STAFF_DB_PATH!)).toThrow(refusal);
    expect(() => manager_home_folder(database, 'synthetic-manager')).toThrow('not registered');
    configure_conversation_start(database, { db_path: path, workspace_root: null });
    expect(() => manager_home_folder(database, 'synthetic-manager')).toThrow(refusal);
  } finally {
    vi.unstubAllEnvs();
  }
});

// A fixed list of cleaned names would miss newer driver homes such as GEMINI_HOME, which point
// tests at the real login.
test('the test environment drops every built-in driver home variable the shell sets', () => {
  const homes = BUILT_IN_MANIFESTS.flatMap(({ manifest }) =>
    manifest.home === undefined ? [] : [manifest.home.environment_name],
  );
  expect(homes).toContain('GEMINI_HOME');
  vi.stubEnv('HOME', process.env.HOME);
  for (const name of homes) vi.stubEnv(name, '/synthetic/real-login');
  const cleanup = clean_test_environment();
  try {
    for (const name of homes) expect(process.env[name]).toBeUndefined();

    // The server of a browser test must not get a setting of the home that started the test.
    const live = '/synthetic/live-home';
    const settings = ['DB_PATH', 'SERVER_URL', 'INSTALL_ROOT', 'A_LATER_SETTING'].flatMap((name) =>
      ['PLAN_', 'PANELS_', 'REGULAR_STAFF_'].map((prefix) => prefix + name),
    );
    for (const name of [...PROVIDER_HOME_NAMES, ...settings]) vi.stubEnv(name, live);
    const given = privateEnvironment(join(process.env.HOME!, 'browser-test'));
    expect(Object.keys(given).filter((name) => given[name] === live)).toEqual([]);
  } finally {
    cleanup();
    vi.unstubAllEnvs();
  }
});
