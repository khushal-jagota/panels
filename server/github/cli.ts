import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandResult, Invocation } from '../cli/contracts.ts';
import { fail_validation } from '../cli/http.ts';
import { settings_for_account } from './relay/agent_settings.ts';

/** Runs `git` or `gh` with one GitHub account, when a home has more than one. */
export async function run_as_account(inv: Invocation): Promise<CommandResult> {
  const [program, ...args] = inv.values.program as string[];
  if (!program) fail_validation(inv, 'give the command after --');
  const folder = await mkdtemp(join(tmpdir(), 'panels-github-account-'));
  try {
    const settings = await settings_for_account(process.env, inv.values.account, folder);
    if (settings === null)
      fail_validation(inv, 'only an agent of Regular Staff can use a GitHub account this way');
    const child = spawn(program!, args, {
      stdio: 'inherit',
      env: { ...process.env, ...settings },
    });
    const exit_code = await new Promise<number>((resolve, reject) => {
      child.once('error', (error: NodeJS.ErrnoException) =>
        error.code === 'ENOENT' ? resolve(127) : reject(error),
      );
      child.once('exit', (code, signal) => resolve(code ?? 128 + constants.signals[signal!]));
    });
    return {
      stdout: '',
      stderr: exit_code === 127 ? `${program} was not found.\n` : '',
      exit_code,
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
