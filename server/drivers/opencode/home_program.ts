import { CHATGPT_PAGE } from '../core/own_program.ts';
import type { HomeProgram, OwnProgramSignIn } from '../core/own_program.ts';

const METHOD = 'chatgpt-token-sharing';
interface Login {
  readonly id: string;
  readonly value: {
    readonly methodID?: string;
    readonly access: string;
    readonly expires: number;
    readonly metadata?: { readonly email?: string };
  };
}
/** OpenCode renews the token here, if less than 5 minutes are left. */
async function login({ run }: HomeProgram): Promise<Login | undefined> {
  const logins = JSON.parse(await run('auth', 'export', 'openai', '--standalone')) as Login[];
  return logins.find(({ value }) => value.methodID === METHOD);
}
export const opencode_home_program: OwnProgramSignIn = {
  kind: 'own_program',
  company: 'ChatGPT',
  minimum_version: '2.6.7',
  sign_in: {
    kind: 'command',
    confirms_on_exit: true,
    arguments: ['auth', 'login', 'openai', '--method', METHOD, '--standalone'],
    link: CHATGPT_PAGE,
  },
  async token(program) {
    const saved = await login(program);
    // OpenCode empties a login that OpenAI refused.
    if (!saved?.value.access) return null;
    const { access, expires, metadata } = saved.value;
    return { secret: access, ends_at_ms: expires, account_label: metadata?.email ?? null };
  },
  async sign_out(program) {
    const saved = await login(program);
    if (saved) await program.run('auth', 'logout', 'openai', saved.id, '--standalone');
  },
  offered: (model) => ({ ...model, model_id: `openai/${model.model_id}` }),
};
