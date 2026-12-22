import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

/** Machine policy comes only from the fixed, root-owned folder. Never use a workspace file. */
export function machine_configuration(name: string): unknown {
  if (!/^[a-z-]+\.json$/.test(name)) throw new Error('Invalid machine configuration name.');
  const file = '/etc/panels/' + name;
  for (const path of ['/etc/panels', file]) {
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
