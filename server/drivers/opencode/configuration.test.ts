/**
 * Isolated OpenCode must keep credentials and sessions in its own machine-owned directory, in both
 * unit layouts, while a normal or custom account is untouched. The proof is on the final child
 * environment only: no OpenCode binary, account, network or live server is used. OpenCode's own
 * storage model is taken from the pinned v1.19.6 source (auth.json and the session database under
 * the XDG-derived data root), so the asserted roots stand in for where the CLI would read and write.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { configuration } from './configuration.ts';
import { isolated_provider_home } from '../core/provider_isolation.ts';
import { acp_child_environment } from '../acp/environment.ts';
import { ConversationRoleMaterials } from '../../conversation/contracts.ts';
import { path_is_within } from '../../core/path_containment.ts';
import { provider_environment } from '../../environments/linux_executor/join.ts';
import { machine_service_environment } from '../../installation/environment.ts';
import type { HomeInstallHost, HomeInstallRequest } from '../../installation/contracts.ts';

type Env = Readonly<NodeJS.ProcessEnv>;

let base: string;
let account: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'opencode-isolation-'));
  account = join(base, 'account');
  await mkdir(account, { recursive: true });
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** The final child environment the executor would hand OpenCode, built from the real merge. */
function child(ambient: Env, identity: (readonly [string, string])[] = []): Record<string, string> {
  return acp_child_environment(
    configuration(ambient),
    {
      role_materials: new ConversationRoleMaterials({
        role_text: '',
        identity_environment_variables: identity,
      }),
    },
    ambient,
  );
}

function host(environment: Env): HomeInstallHost {
  return {
    node_executable: process.execPath,
    system: 'linux',
    architecture: 'x86_64',
    account_home: account,
    uid: 0,
    environment,
    command: (async () => {
      throw new Error('the environment builder runs no commands');
    }) as HomeInstallHost['command'],
  };
}
function request(root: string, isolated_providers: boolean): HomeInstallRequest {
  return {
    root,
    service: 'com.test',
    port: 0,
    isolated_providers,
    archive: '',
    archive_sha256: '',
    revision: '',
  };
}

describe('isolated_provider_home', () => {
  it('reports the home only when it sits in the machine providers folder', () => {
    const root = join(base, 'exec');
    const env = {
      PLAN_EXECUTOR_ROOT: join(root, 'data'),
      OPENCODE_CONFIG_DIR: join(root, 'providers', 'opencode'),
    };
    expect(isolated_provider_home(env, 'OPENCODE_CONFIG_DIR')).toBe(
      join(root, 'providers', 'opencode'),
    );
  });
  it('is not isolated for a custom account outside the providers folder', () => {
    const root = join(base, 'exec');
    const env = {
      PLAN_EXECUTOR_ROOT: join(root, 'data'),
      OPENCODE_CONFIG_DIR: '/tmp/custom-config',
    };
    expect(isolated_provider_home(env, 'OPENCODE_CONFIG_DIR')).toBeNull();
  });
  it('is not isolated without the machine executor root', () => {
    const env = { OPENCODE_CONFIG_DIR: join(base, 'exec', 'providers', 'opencode') };
    expect(isolated_provider_home(env, 'OPENCODE_CONFIG_DIR')).toBeNull();
  });
  it('resolves symlink aliases before the prefix check', async () => {
    const real = join(base, 'real');
    await mkdir(join(real, 'providers', 'opencode'), { recursive: true });
    const alias = join(base, 'alias');
    await symlink(real, alias);
    // The signal arrives through the alias; the home is the real path. Containment must still hold.
    const env = {
      PLAN_EXECUTOR_ROOT: join(alias, 'data'),
      OPENCODE_CONFIG_DIR: join(real, 'providers', 'opencode'),
    };
    const found = isolated_provider_home(env, 'OPENCODE_CONFIG_DIR');
    expect(found).not.toBeNull();
    expect(await realpath(found!)).toBe(await realpath(join(real, 'providers', 'opencode')));
  });
});

describe('OpenCode isolation at the child boundary', () => {
  it('isolates data, state and cache in the Linux executor layout', async () => {
    const root = join(base, 'exec');
    const ambient = {
      ...(await provider_environment(root, true)),
      PLAN_EXECUTOR_ROOT: join(root, 'data'),
      HOME: account,
    };
    const env = child(ambient);
    const home = join(root, 'providers', 'opencode');
    expect(env.OPENCODE_CONFIG_DIR).toBe(home);
    for (const name of ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) {
      expect(env[name]).toBe(home);
      expect(path_is_within(join(root, 'providers'), env[name]!)).toBe(true);
    }
  });

  it('isolates data, state and cache in the home-bundled layout', async () => {
    const root = join(base, 'home');
    const ambient = await machine_service_environment(request(root, true), host({ HOME: account }));
    const env = child(ambient);
    const home = join(root, 'machine', 'providers', 'opencode');
    expect(env.OPENCODE_CONFIG_DIR).toBe(home);
    for (const name of ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) {
      expect(env[name]).toBe(home);
      expect(path_is_within(join(root, 'machine', 'providers'), env[name]!)).toBe(true);
    }
  });

  it('gives two isolated installs separate data roots', async () => {
    const a = join(base, 'a');
    const b = join(base, 'b');
    const envA = child({
      ...(await provider_environment(a, true)),
      PLAN_EXECUTOR_ROOT: join(a, 'data'),
      HOME: account,
    });
    const envB = child({
      ...(await provider_environment(b, true)),
      PLAN_EXECUTOR_ROOT: join(b, 'data'),
      HOME: account,
    });
    expect(envA.XDG_DATA_HOME).not.toBe(envB.XDG_DATA_HOME);
    expect(path_is_within(join(a, 'providers'), envB.XDG_DATA_HOME!)).toBe(false);
  });

  it('leaves a plain non-isolated account on its defaults', async () => {
    const root = join(base, 'home');
    const ambient = await machine_service_environment(
      request(root, false),
      host({ HOME: account }),
    );
    const env = child(ambient);
    // The account's own config default is kept; no isolated data/state/cache is forced on it.
    expect(env.OPENCODE_CONFIG_DIR).toBe(join(account, '.config', 'opencode'));
    expect(env.XDG_DATA_HOME).toBeUndefined();
    expect(env.XDG_STATE_HOME).toBeUndefined();
  });

  it('leaves a custom non-isolated account exactly as the owner set it', async () => {
    const root = join(base, 'home');
    // The owner points OpenCode at a custom config and data pair; the executor inherits both.
    const ambient = {
      ...(await machine_service_environment(
        request(root, false),
        host({ HOME: account, OPENCODE_CONFIG_DIR: '/tmp/custom-config' }),
      )),
      XDG_DATA_HOME: '/tmp/normal-data',
    };
    const env = child(ambient);
    expect(env.OPENCODE_CONFIG_DIR).toBe('/tmp/custom-config');
    expect(env.XDG_DATA_HOME).toBe('/tmp/normal-data');
  });

  it('does not let a conflicting host value win in an isolated child, in both layouts', async () => {
    const exec = join(base, 'exec');
    const executorAmbient = {
      ...(await provider_environment(exec, true)),
      PLAN_EXECUTOR_ROOT: join(exec, 'data'),
      HOME: account,
      // A conflicting host override and a Panels-owned start identity that carries no XDG.
      XDG_DATA_HOME: '/tmp/attacker-data',
    };
    const executorChild = child(executorAmbient, [['PLAN_CONVERSATION_ID', 'c1']]);
    expect(executorChild.XDG_DATA_HOME).toBe(join(exec, 'providers', 'opencode'));

    const home = join(base, 'home');
    const homeAmbient = {
      ...(await machine_service_environment(request(home, true), host({ HOME: account }))),
      XDG_DATA_HOME: '/tmp/attacker-data',
    };
    const homeChild = child(homeAmbient, [['PLAN_CONVERSATION_ID', 'c2']]);
    expect(homeChild.XDG_DATA_HOME).toBe(join(home, 'machine', 'providers', 'opencode'));
  });
});
