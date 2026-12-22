import type { CatalogAnswer } from '../../../conversation/snapshot/contracts.ts';

export type AntigravityCatalogRead =
  { readonly signed_in: false } | { readonly signed_in: true; readonly models: CatalogAnswer };
export type AntigravityCatalogSource = (
  executable: string,
  signal?: AbortSignal,
  deadline_ms?: number,
) => Promise<AntigravityCatalogRead>;
