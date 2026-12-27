import { RunSecrets } from '../../../../command_runs/redaction.ts';
import { without_known_keys } from '../../../../conversation/backends/known_keys.ts';
import { EXECUTOR_CAPABILITY_ENV } from '../../configuration.ts';

/** Each secret that the machine holds, with the name that its marker shows. Null: not read yet. */
export type MachineSecrets = readonly (readonly [name: string, value: string | null])[];

function cleaner(machine_secrets: MachineSecrets): (text: string) => string {
  const secrets = new RunSecrets();
  for (const [name, value] of machine_secrets) if (value !== null) secrets.add(name, value);
  return (text) => without_known_keys(secrets.redacted(text));
}
export const text_without_keys = (text: string, machine_secrets: MachineSecrets): string =>
  cleaner(machine_secrets)(text);

/** An encoded event without keys of a known form, the child's capability or a secret of the machine. */
export function event_without_keys<T>(
  encoded: T,
  capability: string,
  machine_secrets: MachineSecrets,
): T {
  const without = cleaner([[EXECUTOR_CAPABILITY_ENV, capability], ...machine_secrets]);
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') return without(value);
    if (Array.isArray(value)) return value.map(clean);
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clean(item)]));
    return value;
  };
  return clean(encoded) as T;
}
