import { createHash } from 'node:crypto';
import { mkdir, open, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { is_record } from '../../core/records.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { child_lifetime } from '../../lifecycle/owned_processes.ts';
import { driver_environment } from '../core/environment.ts';
import { cline_driver } from './driver.ts';

type Environment = Readonly<Record<string, string | undefined>>;
export interface ClineHost {
  readonly environment: Environment;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly executable: string;
}
interface LocalModel {
  readonly runtime: string;
  readonly base_url: string;
  readonly model: string;
  readonly context_window: number | null;
}

export const LOCAL_MODELS_VERSION = '3.0.77';
const COMMAND_TIMEOUT_MS = 15_000;
const COMMAND_OUTPUT_LIMIT = 1024 * 1024;

function cline_home(environment: Environment): string {
  return environment.CLINE_DIR || join(environment.HOME ?? homedir(), '.cline');
}

/** What Cline writes at the start of its settings when ChatGPT is the present choice. */
const CHATGPT_CHOSEN = Buffer.from('{\n  "version": 1,\n  "lastUsedProvider": "openai-codex"');

/**
 * Provider keys come later in this file. Only yes or no may leave this function, and it reads no
 * byte past the text that it compares.
 */
export async function chatgpt_is_chosen(environment: Environment): Promise<boolean> {
  try {
    const file = await open(join(cline_home(environment), 'data', 'settings', 'providers.json'));
    try {
      const start = Buffer.alloc(CHATGPT_CHOSEN.length);
      await file.read(start, 0, start.length, 0);
      return start.equals(CHATGPT_CHOSEN);
    } finally {
      await file.close();
    }
  } catch {
    return false;
  }
}

async function output_of(host: ClineHost, args: readonly string[], signal?: AbortSignal) {
  const limit = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
  const child = host.one_shot_children.spawn(host.executable, [...args], {
    env: driver_environment(host.environment, cline_driver.manifest.home),
    stdio: ['ignore', 'pipe', 'ignore'],
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
    killSignal: 'SIGKILL',
  });
  let output = '';
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    if (output.length < COMMAND_OUTPUT_LIMIT) output += chunk;
  });
  await child_lifetime(child).closed;
  signal?.throwIfAborted();
  return child.exitCode === 0 ? output : null;
}

function has_local_models(version: string): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!parts) return false;
  const floor = LOCAL_MODELS_VERSION.split('.').map(Number);
  for (const [index, least] of floor.entries()) {
    const part = Number(parts[index + 1]);
    if (part !== least) return part > least;
  }
  return true;
}
const versions = new Map<string, boolean>();
/** An older Cline can take the word `local` as a prompt, so the version is read first. */
export async function knows_local_models(host: ClineHost, signal?: AbortSignal): Promise<boolean> {
  const path = await realpath(host.executable);
  const file = await stat(path);
  const key = `${path}\0${file.ino}\0${file.size}\0${file.mtimeMs}`;
  const known = versions.get(key);
  if (known !== undefined) return known;
  const output = await output_of(host, ['--version'], signal);
  if (output === null) return false;
  const result = has_local_models(output);
  versions.set(key, result);
  return result;
}

/** The local model that Cline marks as its present choice. */
export function model_in_use(output: string): LocalModel | null {
  let state: unknown;
  try {
    state = JSON.parse(output);
  } catch {
    return null;
  }
  if (!is_record(state) || !Array.isArray(state.models)) return null;
  const { runtime, baseUrl } = state;
  const chosen = state.models.find((entry) => is_record(entry) && entry.inUse === true);
  if (typeof runtime !== 'string' || typeof baseUrl !== 'string' || !is_record(chosen)) return null;
  if (typeof chosen.model !== 'string' || !chosen.model) return null;
  return {
    runtime,
    base_url: baseUrl,
    model: chosen.model,
    context_window:
      typeof chosen.contextWindow === 'number' && chosen.contextWindow > 0
        ? chosen.contextWindow
        : null,
  };
}

/**
 * In ACP mode Cline knows a local model only from its settings files, and without that it cannot
 * load a saved session. These files hold no key, and Cline's own files stay as they are.
 */
async function write_local_settings(environment: Environment, local: LocalModel): Promise<string> {
  const { runtime, base_url: baseUrl, model, context_window } = local;
  const contextWindow = context_window === null ? {} : { contextWindow: context_window };
  const files = {
    'providers.json': {
      version: 1,
      lastUsedProvider: runtime,
      modes: {},
      providers: {
        [runtime]: {
          settings: { provider: runtime, model, baseUrl, ...contextWindow },
          updatedAt: new Date(0).toISOString(),
          tokenSource: 'manual',
        },
      },
    },
    'models.json': {
      version: 1,
      providers: {
        [runtime]: {
          provider: { name: runtime, baseUrl, defaultModelId: model },
          models: { [model]: { id: model, name: model, ...contextWindow } },
        },
      },
    },
  };
  const key = createHash('sha256').update(JSON.stringify(local)).digest('hex').slice(0, 16);
  // Cline looks for older settings to move here unless the folder has this name.
  const folder = join(cline_home(environment), 'panels-local-models', key, 'settings');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  for (const [name, content] of Object.entries(files)) {
    // Another start can read the same file now.
    const written = join(folder, `${name}.${process.pid}.${performance.now()}`);
    await writeFile(written, JSON.stringify(content, null, 2), { mode: 0o600 });
    await rename(written, join(folder, name));
  }
  return join(folder, 'providers.json');
}

export interface ClineChoice {
  /** The environment that puts `cline --acp` on the present choice. Empty: start it unchanged. */
  readonly overrides: readonly (readonly [string, string])[];
  readonly local_model: string | null;
  readonly update_first: boolean;
}
const UNCHANGED: ClineChoice = { overrides: [], local_model: null, update_first: false };

/** `cline --acp` looks only for account logins, and takes a Cline account before all others. */
export async function present_choice(host: ClineHost, signal?: AbortSignal): Promise<ClineChoice> {
  if (await chatgpt_is_chosen(host.environment))
    return { ...UNCHANGED, overrides: [['CLINE_PROVIDER', 'openai-codex']] };
  if (!(await knows_local_models(host, signal))) return { ...UNCHANGED, update_first: true };
  const output = await output_of(host, ['local', '--json'], signal);
  const local = output === null ? null : model_in_use(output);
  if (!local) return UNCHANGED;
  return {
    overrides: [
      ['CLINE_PROVIDER', local.runtime],
      // Cline opens no session without a value here. A local server ignores it.
      ['CLINE_API_KEY', 'local'],
      ['CLINE_PROVIDER_SETTINGS_PATH', await write_local_settings(host.environment, local)],
      ['CLINE_MODEL', local.model],
    ],
    local_model: local.model,
    update_first: false,
  };
}
