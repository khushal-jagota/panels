import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CHATGPT_PAGE } from '../core/own_program.ts';
import type { OwnProgramSignIn } from '../core/own_program.ts';

export const pi_home_program: OwnProgramSignIn = {
  kind: 'own_program',
  company: 'ChatGPT',
  minimum_version: '1.11.0',
  sign_in: {
    kind: 'command',
    confirms_on_exit: true,
    // Pi refuses to sign in without a terminal.
    terminal: true,
    arguments: ['auth', 'login', 'openai', '--no-browser'],
    link: CHATGPT_PAGE,
  },
  async token({ run, folder }) {
    const secret = await run(
      ...['auth', 'print-bearer-token', '--provider', 'openai', '--min-expiry', '5m'],
    );
    // Pi prints no end. Its file has it, 3 minutes early.
    const saved = JSON.parse(await readFile(join(folder, 'agent', 'auth.json'), 'utf8')) as {
      openai: { expires: number };
    };
    return { secret: secret.trim(), ends_at_ms: saved.openai.expires, account_label: null };
  },
  sign_out: ({ run }) => run('auth', 'logout', 'openai'),
  // The driver of Pi has no choice of reasoning.
  offered: (model) => ({
    ...model,
    model_id: `openai/${model.model_id}`,
    reasoning_effort_options: [],
    default_reasoning_effort: null,
  }),
};
