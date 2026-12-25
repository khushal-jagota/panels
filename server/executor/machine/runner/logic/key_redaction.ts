import { RunSecrets } from '../../../../command_runs/redaction.ts';
import { without_known_keys } from '../../../../conversation/backends/known_keys.ts';
import { EXECUTOR_CAPABILITY_ENV } from '../../configuration.ts';

/** Each secret that the machine holds, with the name that its marker shows. Null: not read yet. */
export type MachineSecrets = readonly (readonly [name: string, value: string | null])[];

/** An encoded event without keys of a known form, the child's capability or a secret of the machine. */
export function event_without_keys<T>(
  encoded: T,
  capability: string,
  machine_secrets: MachineSecrets,
): T {
  const secrets = new RunSecrets();
  secrets.add(EXECUTOR_CAPABILITY_ENV, capability);
  for (const [name, value] of machine_secrets) if (value !== null) secrets.add(name, value);
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') return without_known_keys(secrets.redacted(value));
    if (Array.isArray(value)) return value.map(clean);
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clean(item)]));
    return value;
  };
  return clean(encoded) as T;
}
