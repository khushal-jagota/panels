import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Send bytes, never a path for the home server to open.
export function read_set(folder: string) {
  const files: Record<string, string> = Object.create(null);
  function visit(path: string) {
    const file = join(folder, path);
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      for (const name of readdirSync(file)) visit(path ? path + '/' + name : name);
    } else {
      if (!stat.isFile() || stat.nlink !== 1) throw Error('Use regular files only.');
      files[path] = readFileSync(file).toString('base64');
    }
  }
  visit('');
  return files;
}
