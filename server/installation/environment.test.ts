import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { machine_service_environment } from './environment.ts';
import type { HomeInstallHost, HomeInstallRequest } from './contracts.ts';

const request = (isolated_providers: boolean) =>
  ({ root: join(tmpdir(), 'panels-root'), port: 1, isolated_providers }) as HomeInstallRequest;
const host = (system: 'linux' | 'darwin', environment: NodeJS.ProcessEnv = {}) =>
  ({
    system,
    account_home: mkdtempSync(join(tmpdir(), 'account-')),
    environment,
  }) as HomeInstallHost;

test('a home install in the default folder leaves CLAUDE_CONFIG_DIR unset, also through a link', async () => {
  const linked = host('linux');
  mkdirSync(join(linked.account_home, 'dotfiles'));
  symlinkSync('dotfiles', join(linked.account_home, '.claude'));
  const environment = { CLAUDE_CONFIG_DIR: join(linked.account_home, 'dotfiles') };
  for (const install of [host('darwin'), host('linux'), { ...linked, environment }]) {
    const environment = await machine_service_environment(request(false), install);
    expect(environment).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(environment).toHaveProperty('CODEX_HOME');
  }
});

test('CLAUDE_CONFIG_DIR is still set when the owner set it, and for isolated providers', async () => {
  expect(
    (
      await machine_service_environment(
        request(false),
        host('darwin', { CLAUDE_CONFIG_DIR: '/owner/claude' }),
      )
    ).CLAUDE_CONFIG_DIR,
  ).toBe('/owner/claude');
  expect(await machine_service_environment(request(true), host('darwin'))).toHaveProperty(
    'CLAUDE_CONFIG_DIR',
  );
});
