import { RunSecrets } from '../../../../command_runs/redaction.ts';
import { without_known_keys } from '../../../../conversation/backends/known_keys.ts';
import { EXECUTOR_CAPABILITY_ENV } from '../../configuration.ts';

/** An encoded event without keys of a known form, the child's capability or the machine's key. */
export function event_without_keys<T>(
  encoded: T,
  capability: string,
  machine_credential: string | null,
): T {
  const secrets = new RunSecrets();
  secrets.add(EXECUTOR_CAPABILITY_ENV, capability);
  if (machine_credential !== null) secrets.add('MACHINE_CREDENTIAL', machine_credential);
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') return without_known_keys(secrets.redacted(value));
    if (Array.isArray(value)) return value.map(clean);
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clean(item)]));
    return value;
  };
  return clean(encoded) as T;
}
