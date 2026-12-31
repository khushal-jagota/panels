// Risk: a program that starts, signs in or reads its models or allowance with the folder of another
// login works on the wrong account. No other test runs the programs with a second account.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { expect, onTestFinished, test, vi } from 'vitest';
import {
  ConversationAccess,
  ConversationRoleMaterials,
  ResolvedConversationStart,
  WorkspacePathPolicy,
} from '../../../conversation/contracts.ts';
import { ChildProcesses, OneShotChildren } from '../../../lifecycle/owned_processes.ts';
import { uncontained_worker_supervision } from '../../../drivers/testing/uncontained_supervision.ts';
import { RECORD_ROOT_ENV } from '../../../worker_supervision/config.ts';
import type { BackendRequest } from '../../wire.generated.ts';
import { create_machine_adapter_host, load_executor_drivers } from '../adapters.ts';
import type { LoadedExecutorDriver } from '../adapters.ts';
import { create_machine_catalog } from '../catalog/production.ts';
import { ExecutorPaths } from '../configuration.ts';
import { production_bindings } from '../host/entry.ts';

const drivers = await load_executor_drivers();
const ACCOUNTS = ['acc_one', 'acc_two'];
/** Names that a program itself reads for a login or for the address of its provider. */
const LOGIN_NAMES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CODEX_ACCESS_TOKEN',
  'CODEX_API_KEY',
  'FACTORY_API_KEY',
  'KIMI_API_KEY',
  'KIMI_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENROUTER_API_KEY',
  'QODER_PERSONAL_ACCESS_TOKEN',
  'XAI_API_KEY',
];

/** What keeps an added account apart from the first one, beside its folder. */
const ONLY_ADDED: Record<string, RegExp[]> = {
  factory_droid: [/^FACTORY_DISABLE_KEYRING=1$/m],
  hermes_agent: [/^HERMES_DISABLE_LAZY_INSTALLS=1$/m, /^  adopt_external_logins: false$/m],
  oh_my_pi: [/^OMP_AUTH_ENCRYPT=0$/m, /^HOME=.+agent-accounts\/oh_my_pi\/acc_\w+\/home$/m],
};

async function check(driver: LoadedExecutorDriver) {
  const root = mkdtempSync(join(tmpdir(), 'accounts-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const { manifest } = driver;
  const calls = join(root, 'calls');
  const work = join(root, 'work');
  const bin = join(root, 'program/bin');
  for (const folder of [calls, work, bin]) mkdirSync(folder, { recursive: true });
  const executable = join(bin, manifest.executable.name);
  const version = driver.driver_kind === 'grok_build' ? 'grok 99.0.0 (0) [unified]' : '99.0.0';
  writeFileSync(
    executable,
    `#!/bin/sh
{ env; echo "argv $*"; cat "$HERMES_HOME/config.yaml" "$HERMES_HOME/auth.json"; } 2>/dev/null > "${calls}/$$"
[ "$1" = --version ] && echo "${version}" && exit 0
exit 1
`,
    { mode: 0o700 },
  );
  // MastraCode is a package that Regular Staff loads into a process of its own.
  writeFileSync(
    join(root, 'program/package.json'),
    JSON.stringify({
      name: manifest.executable.name,
      version: '0.52.1',
      bin: { [manifest.executable.name]: `bin/${manifest.executable.name}` },
      main: 'main.mjs',
    }),
  );
  writeFileSync(
    join(root, 'program/main.mjs'),
    `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(calls)} + '/' + process.pid, Object.entries(process.env).map((pair) => pair.join('=')).join('\\n'));
process.exit(1);`,
  );
  // Each setting of the machine that can lead a program to another login.
  const machine = Object.fromEntries(
    [
      manifest.home!.environment_name,
      ...manifest.launcher_environment_names,
      ...LOGIN_NAMES,
      ...['CONFIG', 'DATA', 'STATE', 'CACHE'].map((kind) => `XDG_${kind}_HOME`),
    ]
      .filter((name) => name !== manifest.executable.override_environment_name)
      .map((name) => [name, join(root, 'of-the-machine', name)]),
  );
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const executor_root = join(root, 'executor');
  const host_with = (environment: NodeJS.ProcessEnv) =>
    create_machine_adapter_host({
      drivers: [driver],
      executor_root,
      environment: { PATH: process.env.PATH, ...machine, ...environment },
      executable_path: () => executable,
      child_processes,
      one_shot_children,
      panels_server_url: 'http://127.0.0.1:9',
      worker_supervision: uncontained_worker_supervision(one_shot_children),
    });
  const host = host_with({ HOME: root });
  const catalog = create_machine_catalog({
    host,
    child_processes,
    one_shot_children,
    on_failure: (error) => {
      throw error;
    },
  });
  const [{ instance_id }] = host.drivers as [(typeof host.drivers)[number]];
  const answer = async (reading: ReturnType<typeof catalog.read_result>) => {
    const result = await reading;
    try {
      return JSON.parse(await text(await result.open()));
    } finally {
      await result.close();
    }
  };
  const ask = async (operation: BackendRequest['operation'], account_id: string) =>
    (
      await answer(
        catalog.backend_result(operation, { backend_key: instance_id, operation, account_id }),
      )
    ).backend_result;
  const list = (account_id: string) =>
    answer(catalog.read_result('list', { backend_key: instance_id, account_id, refresh: true }));
  const start = async (
    account_id: string,
    on = host,
    vendor_session_cursor: string | null = null,
  ) => {
    const resolved = new ResolvedConversationStart({
      conversation_id: 'conversation',
      backend_key: instance_id,
      account_id,
      model: 'model',
      reasoning_effort: null,
      role_materials: new ConversationRoleMaterials({
        role_text: '',
        identity_environment_variables: [[RECORD_ROOT_ENV, join(root, 'processes')]],
      }),
      workspace_folder: work,
      workspace_path_policy: WorkspacePathPolicy.absolute,
      access: ConversationAccess.full,
    });
    const child = on.factory(resolved)({
      resolved_start: resolved,
      event_sink: { report: async () => {} },
      message_files: {} as never,
    });
    try {
      await child.start(resolved, { vendor_session_cursor });
    } finally {
      await child.stop();
    }
  };
  /** The removal of an account finds a leftover agent by the account in its process record. */
  const recorded_accounts = () =>
    readdirSync(join(root, 'processes'))
      .filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(readFileSync(join(root, 'processes', name), 'utf8')).added_account);
  /** Runs one action and checks the settings of each program that it started. */
  const uses = async (what: string, account_id: string, action: () => Promise<unknown>) => {
    const outcome = await action().catch((error: unknown) => error);
    const seen = readdirSync(calls).map((name) => readFileSync(join(calls, name), 'utf8'));
    for (const name of readdirSync(calls)) rmSync(join(calls, name));
    const label = `${driver.label}: ${what}`;
    expect(seen.length, `${label} started no program: ${outcome}`).toBeGreaterThan(0);
    const other = ACCOUNTS.find((id) => id !== account_id)!;
    // Only Regular Staff reads a PLAN_ setting. Without another one, the program uses the login of the
    // person. The version command reads no login, so it counts only when nothing else ran.
    const with_login = seen.filter((settings) => !/^argv --version$/m.test(settings));
    for (const settings of with_login.length ? with_login : seen)
      expect(settings.replace(/^(?:PLAN|REGULAR_STAFF)_.*$/gm, ''), label).toContain(
        join(executor_root, 'agent-accounts', instance_id, account_id),
      );
    for (const settings of seen) {
      expect(settings, label).toContain(
        join(executor_root, 'agent-accounts', instance_id, account_id),
      );
      expect(settings, label).not.toContain(other);
      expect(settings, label).not.toContain('of-the-machine');
      // Claude without both of them reads the login of the machine account.
      expect(settings, label).toMatch(/^HOME=.+/m);
      if (instance_id === 'claude')
        expect(settings, label).toMatch(/^CLAUDE_CONFIG_DIR=.+agent-accounts/m);
      for (const setting of /^argv --version$/m.test(settings)
        ? []
        : (ONLY_ADDED[instance_id] ?? []))
        expect(settings, label).toMatch(setting);
    }
  };
  // The files of the person that an added Oh My Pi account must not find in its home.
  const person = join(root, '.omp');
  mkdirSync(join(person, 'agent'), { recursive: true });
  for (const file of ['.env', 'agent/agent.db', 'settings'])
    writeFileSync(join(person, file), 'of the person');
  for (const part of ['installs', 'tools'])
    mkdirSync(join(root, '.hermes', part), { recursive: true });
  try {
    for (const account_id of ACCOUNTS) {
      const folder = join(executor_root, 'agent-accounts', instance_id, account_id);
      const refusal = 'This account is not signed in on this machine.';
      await expect(start(account_id)).rejects.toThrow(refusal);
      expect(await ask('capabilities', account_id)).toMatchObject({ can_sign_in: true });
      expect(await ask('sign_in_read', account_id)).toEqual({ sign_in: null });
      expect(await ask('sign_out', account_id)).toMatchObject({ error: { message: refusal } });
      expect(existsSync(folder)).toBe(false);
      await uses('sign-in', account_id, () => ask('sign_in_start', account_id));
      expect(statSync(folder).mode & 0o777).toBe(0o700);
      // Hermes lists its models in a scratch folder that links to this file.
      if (instance_id === 'hermes_agent')
        writeFileSync(join(folder, 'auth.json'), JSON.stringify({ fake: folder }));
    }
    for (const account_id of ACCOUNTS) {
      const { reports_allowance_usage } = await ask('capabilities', account_id);
      await uses('start', account_id, () => start(account_id));
      expect(recorded_accounts(), driver.label).toContain(`${instance_id}/${account_id}`);
      const no_home = host_with({});
      await uses('start without HOME', account_id, () => start(account_id, no_home));
      await uses('models', account_id, () => list(account_id));
      if (reports_allowance_usage)
        await uses('allowance', account_id, () => ask('refresh_usage', account_id));
      if (manifest.sign_out) await uses('sign-out', account_id, () => ask('sign_out', account_id));
      expect(host.native_skill_home(instance_id, account_id).path).toBe(
        join(executor_root, 'agent-accounts', instance_id, account_id),
      );
    }
    if (ONLY_ADDED[instance_id]) {
      await start(instance_id).catch(() => {});
      await list(instance_id);
      for (const name of readdirSync(calls))
        for (const setting of ONLY_ADDED[instance_id])
          expect(readFileSync(join(calls, name), 'utf8'), driver.label).not.toMatch(setting);
      expect(readdirSync(calls).length).toBeGreaterThan(1);
    }
    if (instance_id === 'hermes_agent')
      for (const account_id of [...ACCOUNTS, instance_id]) {
        const added = account_id !== instance_id;
        const account = added
          ? join(executor_root, 'agent-accounts', instance_id, account_id)
          : machine.HERMES_HOME!;
        const chat = added
          ? join(account, 'regular-staff-chats/conversation/conversation')
          : join(executor_root, 'agent-chats', instance_id, 'conversation/conversation');
        await check_own_home(account, chat, () => start(account_id, host, 'session'));
      }
    if (instance_id === 'oh_my_pi') {
      const shared = join(executor_root, 'agent-accounts/oh_my_pi/acc_one/home/.omp');
      expect(readFileSync(join(shared, 'settings'), 'utf8')).toBe('of the person');
      expect(readdirSync(shared)).toEqual(expect.arrayContaining(['plugins', 'run']));
      for (const file of ['.env', 'agent']) expect(readdirSync(shared)).not.toContain(file);
    }
    expect(host.added_accounts()).toEqual(
      ACCOUNTS.map((account_id) => ({ program: instance_id, account_id })),
    );
  } finally {
    await catalog.stop({ deadline: performance.now() / 1000 + 10 });
  }
}

/** A conversation of Hermes has its own home, with the login and an earlier session of the account. */
async function check_own_home(account: string, chat: string, resume: () => Promise<unknown>) {
  const link = (name: string) => readlinkSync(join(chat, name));
  for (const name of ['auth.json', 'auth.lock', '.env', 'config.yaml', 'skills', 'mcp-tokens'])
    expect(link(name)).toBe(join(account, name));
  for (const folder of [chat, dirname(chat)]) expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(statSync(join(chat, '.regular-staff-identity.json')).mode & 0o777).toBe(0o600);
  expect(existsSync(join(chat, 'state.db'))).toBe(false);

  // Hermes ties the settings of a session to its home, and refuses it in another one.
  const policy = (home: string) =>
    JSON.stringify({
      policy: { config_secret_ref: `profile-config-v1:${JSON.stringify({ home, profile: home })}` },
    });
  const store = join(account, 'state.db');
  const db = new DatabaseSync(store);
  db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE sessions(id, end_reason);
    CREATE TABLE state_meta(key PRIMARY KEY, value); INSERT INTO sessions VALUES('session', NULL)`);
  const insert = db.prepare('INSERT INTO state_meta VALUES(?,?)');
  insert.run('gateway.local_policy.v1:session', policy(account));
  insert.run('gateway.local_policy.v1:other', policy('/another/home'));
  const values = (from: DatabaseSync) =>
    from
      .prepare('SELECT value FROM state_meta ORDER BY key')
      .all()
      .map(({ value }) => value);
  await resume().catch(() => {});
  const copy = new DatabaseSync(join(chat, 'state.db'));
  expect(values(copy)).toEqual([policy('/another/home'), policy(chat)]);
  expect(values(db)).toEqual([policy('/another/home'), policy(account)]);
  // Later starts keep what the conversation has now.
  copy.exec("INSERT INTO sessions VALUES('later', NULL)");
  copy.close();
  await resume().catch(() => {});
  const kept = new DatabaseSync(join(chat, 'state.db'));
  expect(kept.prepare('SELECT count(*) AS count FROM sessions').get()).toEqual({ count: 2 });
  kept.close();
  db.close();
}

/** Recorded usage counts the first account and each added one, also one that came later. */
async function check_usage() {
  const root = mkdtempSync(join(tmpdir(), 'accounts-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const environment = {
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
  };
  const paths = new ExecutorPaths(join(root, 'executor'));
  const added = ['claude', 'codex'].map((program) =>
    join(paths.root, 'agent-accounts', program, 'acc_one'),
  );
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const owners = { child_processes, one_shot_children };
  const bindings = production_bindings(
    {
      paths,
      revision: 'synthetic',
      executor_id: 'synthetic',
      panels_server_url: 'http://127.0.0.1:9',
      runtime: { child: true, ready_path: null, handoff_path: null },
    },
    environment,
    drivers.filter(({ driver_kind }) => ['claude', 'codex'].includes(driver_kind)),
  );
  const host = bindings.adapters({
    ...owners,
    worker_supervision: uncontained_worker_supervision(one_shot_children),
  } as never);
  const catalog = bindings.catalog(host, owners as never, () => {}, {} as never);
  // The usage worker keeps the test switch, so it asks nobody for prices.
  vi.stubEnv('VITEST', 'true');
  const read = async () => {
    const result = await catalog.backend_result('usage', {
      backend_key: '',
      operation: 'read_usage_summary',
      usage_summary_input: { sinceDay: '2026-08-01', untilDay: '2026-08-02', timeZone: 'UTC' },
    });
    try {
      const { sources, buckets } = JSON.parse(await text(await result.open())).backend_result;
      return {
        folders: sources.map((source: any) => source.fingerprint.resolvedHomePath).sort(),
        buckets: buckets.length,
      };
    } finally {
      await result.close();
    }
  };
  try {
    const first = [join(root, 'claude/projects'), join(root, 'codex/sessions')];
    expect(await read()).toEqual({ folders: first, buckets: 0 });
    for (const folder of added) mkdirSync(join(folder, 'projects/p'), { recursive: true });
    writeFileSync(
      join(added[0]!, 'projects/p/session.jsonl'),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-08-01T10:00:00Z',
        sessionId: 'session',
        requestId: 'request',
        message: { id: 'message', model: 'test', usage: { input_tokens: 10, output_tokens: 5 } },
      }) + '\n',
    );
    expect(await read()).toEqual({
      folders: [...first, join(added[0]!, 'projects'), join(added[1]!, 'sessions')].sort(),
      buckets: 1,
    });
  } finally {
    await catalog.stop({ deadline: performance.now() / 1000 + 10 });
  }
}

test('each program uses the folder of the account that a request names, and its usage counts', async () => {
  // The programs here are fakes in a temporary folder, so the real process code can run them.
  vi.stubEnv('VITEST', undefined);
  // This is where a machine without HOME looks.
  const machine_home = mkdtempSync(join(tmpdir(), 'accounts-home-'));
  onTestFinished(() => rmSync(machine_home, { recursive: true, force: true }));
  vi.stubEnv('HOME', machine_home);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('This test has no network.')));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const one = drivers.filter(({ manifest }) => manifest.accounts !== 'several');
  const several = drivers.filter(({ manifest }) => manifest.accounts === 'several');
  // A new driver must say which it is. The proof of `several` is beside the word in its manifest.
  expect(one.map(({ manifest }) => manifest.accounts)).toEqual(one.map(() => 'one'));
  for (let index = 0; index < several.length; index += 4)
    await Promise.all(several.slice(index, index + 4).map(check));
  await check_usage();
}, 120_000);
