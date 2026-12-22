import { WorkerUnitError } from './contracts.ts';

/** Quote EnvironmentFile values without shell or systemd variable expansion. */
export function environment_file(environment: Readonly<Record<string, string>>): string {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(environment)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*(?![\s\S])/.test(name) || value.includes('\0')) {
      throw new WorkerUnitError(`Invalid environment entry for Worker: ${JSON.stringify(name)}`);
    }
    const escaped = value
      .replaceAll('\\', '\\\\')
      .replaceAll('"', '\\"')
      .replaceAll('$', '\\$')
      .replaceAll('`', '\\`');
    lines.push(`${name}="${escaped}"\n`);
  }
  return lines.join('');
}

export function shell_quote(value: string): string {
  if (!value) return "''";
  if (/^[\w@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}
