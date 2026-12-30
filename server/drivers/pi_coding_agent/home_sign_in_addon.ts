/** Pi loads this file on a machine that uses the sign-ins of the home. */
// @ts-expect-error Pi gives its own packages to an extension.
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { home_token, plan_models } from '../core/home_sign_in_addon.ts';

interface Provider {
  readonly id: string;
  getModels(): readonly { readonly id: string }[];
}
export default async function (pi: { registerProvider(provider: unknown): void }): Promise<void> {
  const openai = (builtinProviders() as Provider[]).find(({ id }) => id === 'openai')!;
  const allowed = await plan_models();
  pi.registerProvider({
    ...openai,
    getModels: () => openai.getModels().filter(({ id }) => allowed?.has(id) ?? true),
    auth: {
      apiKey: {
        name: 'ChatGPT sign-in of the home',
        check: async () => ({ type: 'api_key', source: 'the home' }),
        // Pi asks before each request, so a new token reaches a turn that already runs.
        resolve: async () => ({ auth: { apiKey: await home_token() }, source: 'the home' }),
      },
    },
  });
}
