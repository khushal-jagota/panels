import { existsSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { BackendSpawnFailed, SessionLoadFailed } from '../../conversation/backends/contracts.ts';
import { keep_identity } from '../../agent_identity/kept_identity.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { is_record } from '../../core/records.ts';
import { ADDED_ACCOUNT_ENV } from '../../worker_supervision/config.ts';
import { acp_child_environment } from '../acp/environment.ts';
import { acp_runtime, type AcpConversation } from '../acp/runtime.ts';
import type { ExecutorDriver, ExecutorDriverHost } from '../core/executor.ts';
import {
  before_model_read,
  finish_model_read,
  PreviousReading,
  stop_background_process,
} from './background_process.ts';
import { bring_sessions, copy_session_store, share_account } from './chat_home.ts';
import { hermes_agent_driver } from './driver.ts';
import {
  KEEPS_SHARED_PARTS,
  release_start_files,
  share_installed_parts,
} from './installed_parts.ts';

function home(env: Readonly<NodeJS.ProcessEnv>) {
  return resolve(env.HERMES_HOME || join(env.HOME || homedir(), '.hermes'));
}

/** Without this setting, Hermes uses the login of Claude Code for Anthropic models. */
const OWN_LOGINS_ONLY = 'auth:\n  adopt_external_logins: false\n';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  const folder = home(env);
  if (!env[ADDED_ACCOUNT_ENV]) return [['HERMES_HOME', folder]];
  const config = join(folder, 'config.yaml');
  if (!existsSync(config)) writeFileSync(config, OWN_LOGINS_ONLY, { mode: 0o600 });
  const first_home = join(env.HOME || homedir(), '.hermes');
  return [['HERMES_HOME', folder], ...share_installed_parts(first_home, folder)];
}

/** A company can set the settings of Hermes in one folder. Ours must not take its place. */
const is_managed = async ({ environment }: Pick<ExecutorDriverHost, 'environment'>) =>
  Boolean(environment.HERMES_MANAGED_DIR?.trim()) ||
  (await stat('/etc/hermes').then(
    (found) => found.isDirectory(),
    () => false,
  ));

/** Else the process of a chat also connects the chat apps and runs the timers of the person. */
const SESSIONS_ONLY = ['HERMES_SINGLE_QUERY_SESSION', '1'] as const;

async function chat_configuration(
  values: (readonly [string, string])[],
  { host, start, session_id }: AcpConversation,
): Promise<(readonly [string, string])[]> {
  if (!host.make_chat_folder)
    throw new BackendSpawnFailed('Hermes Agent runs only with the machine code.');
  const account = home(Object.fromEntries(values));
  const chat = host.make_chat_folder();
  await stop_chat(host, chat);
  share_account(account, chat);
  if (session_id !== null) await bring_sessions(account, chat);
  const managed = join(chat, 'regular-staff');
  await rm(managed, { recursive: true, force: true });
  const switches_off = start.old_copies_off && !(await is_managed(host));
  if (switches_off) {
    const mcp_servers = Object.fromEntries(
      start.old_copies_off.map(({ name }) => [name, { enabled: false }]),
    );
    await mkdir(managed);
    await writeFile(join(managed, 'config.yaml'), JSON.stringify({ mcp_servers }));
  }
  const own = [
    ...values,
    ...share_installed_parts(account, chat),
    SESSIONS_ONLY,
    ['HERMES_HOME', chat] as const,
    ...(switches_off ? [['HERMES_MANAGED_DIR', managed] as const] : []),
  ];
  keep_identity(chat, acp_child_environment(own, start, host.environment));
  return own;
}

/** A process that is left of an earlier start has an old identity. */
const stop_chat: NonNullable<ExecutorDriver['stop_chat']> = (host, chat) =>
  stop_home(host, [['HERMES_HOME', chat], KEEPS_SHARED_PARTS]);

type StopHost = Pick<ExecutorDriverHost, 'environment' | 'executable' | 'child_processes'>;
async function stop_home(host: StopHost, values: (readonly [string, string])[]) {
  const environment = acp_child_environment(values, { role_materials: null }, host.environment);
  await stop_background_process(host, environment);
  release_start_files(environment.HERMES_HOME!);
}

async function saved_session(path: string, id: string) {
  const wal = statSync(path + '-wal', { throwIfNoEntry: false });
  const scratch = wal?.size ? await mkdtemp(join(tmpdir(), 'panels-hermes-')) : null;
  try {
    const source = scratch ? join(scratch, 'state.db') : path;
    if (scratch && !(await copy_session_store(path, source))) return;
    const uri = pathToFileURL(source);
    if (!scratch) uri.searchParams.set('immutable', '1');
    const db = new DatabaseSync(uri.href, { readOnly: true });
    try {
      return db.prepare('SELECT end_reason FROM sessions WHERE id = ?').get(id);
    } finally {
      db.close();
    }
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

export async function check_resume(id: string, environment: Readonly<NodeJS.ProcessEnv>) {
  const session = await saved_session(join(home(environment), 'state.db'), id).catch(
    () => undefined,
  );
  if (!session)
    throw new SessionLoadFailed(
      'Regular Staff could not verify the saved Hermes session. No message was sent.',
    );
  // An ordinary branch also has a parent; only compression retires the original this way.
  if (session.end_reason === 'compression')
    throw new SessionLoadFailed(
      'Hermes moved this conversation to a new session during compression. Regular Staff cannot safely resume it. No message was sent.',
    );
}

// Hermes 0.18 returns {} for an unknown session, so only its provenance proves a load.
export function session_models(response: unknown, session_id: string) {
  const meta = is_record(response) && response._meta;
  const agent = is_record(meta) && meta.hermes;
  const provenance = is_record(agent) && agent.sessionProvenance;
  if (
    !is_record(provenance) ||
    provenance.acpSessionId !== session_id ||
    provenance.currentHermesSessionId !== session_id
  )
    throw new SessionLoadFailed(
      'Hermes Agent could not confirm the requested session. No message was sent.',
    );
  const models = is_record(response) && response.models;
  if (
    !is_record(models) ||
    typeof models.currentModelId !== 'string' ||
    !Array.isArray(models.availableModels)
  )
    throw new SessionLoadFailed(
      'Hermes Agent did not report its models. Check the provider with `hermes setup`.',
    );
  const entries = models.availableModels.flatMap((entry: unknown) =>
    is_record(entry) && typeof entry.modelId === 'string' && typeof entry.name === 'string'
      ? [
          model({
            model_id: entry.modelId,
            display_name: entry.name,
            reasoning_effort_options: null,
          }),
        ]
      : [],
  );
  return { current: models.currentModelId, entries };
}

const { executor: acp_executor, create_instance } = acp_runtime(
  {
    driver: hermes_agent_driver,
    launch_args: ['acp'],
    async environment(env, cwd) {
      await before_model_read(home(env));
      // session/new writes state.db, so share the machine's provider setup, never its session
      // database.
      const scratch = join(cwd, '.hermes');
      await mkdir(scratch);
      configuration(env);
      for (const file of ['config.yaml', '.env', 'auth.json']) {
        const source = join(home(env), file);
        if (existsSync(source)) await symlink(source, join(scratch, file));
      }
      return [
        ['HERMES_HOME', scratch],
        SESSIONS_ONLY,
        ...share_installed_parts(home(env), scratch),
      ];
    },
    environment_error: (error) => (error instanceof PreviousReading ? error.message : null),
    stop_leftover: (host, env, options) =>
      finish_model_read(home(host.environment), env.HERMES_HOME!, () =>
        stop_background_process(host, env, options),
      ),
    async read_models(session) {
      const { entries, current } = session_models(session, session.sessionId);
      return answer({ models: entries, default_model_id: current, complete: true });
    },
  },
  {
    label: hermes_agent_driver.client.label,
    session_models,
    check_resume,
    session_mode: ({ mode }) => mode,
  },
  configuration,
  chat_configuration,
);

export { create_instance };
export const executor: ExecutorDriver = {
  ...acp_executor,
  sign_in_environment: configuration,
  keeps_old_copies: is_managed,
  stop_chat,
  async stop_leftover(host) {
    for (const chat of host.chat_folders?.() ?? []) await stop_chat(host, chat);
    // The person can have started the process of the first account.
    if (host.environment[ADDED_ACCOUNT_ENV]) await stop_home(host, configuration(host.environment));
  },
};
