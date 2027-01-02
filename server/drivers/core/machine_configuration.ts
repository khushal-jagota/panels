import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

/** An administrator made this folder, so a file in the earlier one still counts. */
export function machine_configuration_file(name: string): string {
  const newest = join('/etc/regular-staff', name);
  const earlier = join('/etc/panels', name);
  return !existsSync(newest) && existsSync(earlier) ? earlier : newest;
}

export function machine_configuration(name: string): unknown {
  if (!/^[a-z-]+\.json$/.test(name)) throw new Error('Invalid machine configuration name.');
  const file = machine_configuration_file(name);
  for (const path of [dirname(file), file]) {
    const info = lstatSync(path);
    if (
      info.uid !== 0 ||
      (path === file ? !info.isFile() : !info.isDirectory()) ||
      (info.mode & 0o022) !== 0
    )
      throw new Error('Unsafe agent configuration');
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function local_command(raw: unknown): readonly string[] | undefined {
  if (raw === undefined) return;
  if (
    !Array.isArray(raw) ||
    !raw.length ||
    !raw.every((part) => typeof part === 'string' && !part.includes('\0')) ||
    !isAbsolute(raw[0])
  )
    throw new Error('Expected an absolute local command.');
  return raw;
}
