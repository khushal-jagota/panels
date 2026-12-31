import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDatabase, createReadAccess } from '../core/database/index.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import {
  agent_resolve_from_sql,
  configure_conversation_start,
  manager_home_folder,
} from '../runtime/conversation_start.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
import { clean_test_environment } from './clean_environment.ts';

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
  } finally {
    cleanup();
    vi.unstubAllEnvs();
  }
});
