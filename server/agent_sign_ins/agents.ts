/** The agents that can use a sign-in of the home. */
import { PlannerError } from '../core/contracts.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
import { default_instance_id_for_driver } from '../drivers/core/identity.ts';
import type { DriverManifest, HomeSignInKind } from '../drivers/core/manifest.ts';

interface Agent {
  readonly label: string;
  readonly manifest: DriverManifest;
  readonly kind: HomeSignInKind;
}
export const AGENTS: ReadonlyMap<string, Agent> = new Map<string, Agent>(
  BUILT_IN_MANIFESTS.flatMap(({ driver_kind, client, manifest }) =>
    manifest.home_sign_in === undefined
      ? []
      : [
          [
            default_instance_id_for_driver(driver_kind),
            { label: client.label, manifest, kind: manifest.home_sign_in },
          ] as const,
        ],
  ),
);
/** A cloud computer has no sign-ins of its own, so another agent would wait there for ever. */
export function require_home_sign_in(backend_key: string): void {
  if (AGENTS.has(backend_key)) return;
  const label =
    BUILT_IN_MANIFESTS.find(
      ({ driver_kind }) => default_instance_id_for_driver(driver_kind) === backend_key,
    )?.client.label ?? backend_key;
  throw new PlannerError(
    'validation',
    `${label} cannot run in the cloud. Choose one of these agents: ${[...AGENTS.values()].map((agent) => agent.label).join(', ')}.`,
    { employee_backend: backend_key },
  );
}
