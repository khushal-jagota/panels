/** OpenCode 2 loads this folder on a machine that uses the sign-ins of the home. */
import { home_token, plan_models } from '../../core/home_sign_in_addon.ts';

interface Model {
  readonly id: string;
  readonly modelID?: string;
  enabled: boolean;
}
interface Context {
  readonly model: {
    transform(
      change: (models: {
        list(provider: string): readonly Model[];
        update(provider: string, id: string, change: (model: Model) => void): void;
      }) => void,
    ): Promise<unknown>;
  };
  readonly session: {
    hook(
      name: 'http.request',
      change: (event: { readonly sessionID: string; readonly request: Request }) => Promise<void>,
      options: { readonly providerID: string },
    ): Promise<unknown>;
  };
}
export default {
  id: 'panels.home-sign-in',
  async setup({ model, session }: Context): Promise<void> {
    // OpenCode runs this before each request, so a new token reaches a turn that already runs.
    await session.hook(
      'http.request',
      async ({ sessionID, request }) => {
        request.headers.set('authorization', `Bearer ${await home_token()}`);
        // ChatGPT finds the saved start of a prompt by this header.
        request.headers.set('session-id', sessionID);
      },
      { providerID: 'openai' },
    );
    const allowed = await plan_models();
    if (allowed === null) return;
    await model.transform((models) => {
      for (const { id, modelID } of models.list('openai'))
        if (!allowed.has(modelID ?? id))
          models.update('openai', id, (hidden) => {
            hidden.enabled = false;
          });
    });
  },
};
