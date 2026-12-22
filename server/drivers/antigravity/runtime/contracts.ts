import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';

export type AntigravityCatalogRead =
  | { readonly signed_in: false }
  | {
      readonly signed_in: true;
      readonly initial: readonly SessionConfigOption[];
      /** agy reports the thinking levels of the selected model only. */
      readonly after_selecting: ReadonlyMap<string, readonly SessionConfigOption[]>;
    };
export type AntigravityCatalogSource = (
  executable: string,
  signal?: AbortSignal,
) => Promise<AntigravityCatalogRead>;
