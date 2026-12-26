import { constants, existsSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { SessionLoadFailed } from '../../conversation/backends/contracts.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { is_record } from '../../core/records.ts';
import { ADDED_ACCOUNT_ENV } from '../../worker_supervision/config.ts';
import { acp_child_environment } from '../acp/environment.ts';
import { acp_runtime } from '../acp/runtime.ts';
import type { ExecutorDriver } from '../core/executor.ts';
import { stop_background_process } from './background_process.ts';
import { hermes_agent_driver } from './driver.ts';
import { share_installed_parts } from './installed_parts.ts';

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

function session_row(path: string, id: string, immutable: boolean) {
  const uri = pathToFileURL(path);
  if (immutable) uri.searchParams.set('immutable', '1');
  const db = new DatabaseSync(uri.href, { readOnly: true });
  try {
    return db.prepare("SELECT end_reason FROM sessions WHERE id = ? AND source = 'acp'").get(id);
  } finally {
    db.close();
  }
}

// Even read-only SQLite can create sidecars or update shared reader marks, and immutable mode
// ignores the WAL.
async function saved_session(path: string, id: string) {
  const wal = path + '-wal';
  const revision = () =>
    [path, wal].map((file) => {
      const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
      return stat && { inode: stat.ino, changed: stat.ctimeNs, size: stat.size };
    });
  const before = revision();
  const scratch = before[1]?.size ? await mkdtemp(join(tmpdir(), 'panels-hermes-')) : null;
  try {
    let source = path;
    if (scratch) {
      source = join(scratch, 'state.db');
      await copyFile(path, source, constants.COPYFILE_FICLONE);
      await copyFile(wal, source + '-wal', constants.COPYFILE_FICLONE);
    }
    const row = session_row(source, id, !scratch);
    if (isDeepStrictEqual(before, revision())) return row;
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
        // Else its background process also connects the chat apps and runs the timers of the person.
        ['HERMES_SINGLE_QUERY_SESSION', '1'],
        ...share_installed_parts(home(env), scratch),
      ];
    },
    stop_leftover: stop_background_process,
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
);

export { create_instance };
export const executor: ExecutorDriver = {
  ...acp_executor,
  sign_in_environment: configuration,
  stop_leftover: (host) =>
    stop_background_process(
      host,
      acp_child_environment(
        configuration(host.environment),
        { role_materials: null },
        host.environment,
      ),
    ),
};
