import { lstat, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function macho_arm64(path: string, executable = false): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || (executable && !(info.mode & 0o111)))
    throw new Error(`Required native file is not regular/executable: ${path}`);
  const file = await open(path, 'r');
  try {
    const bytes = Buffer.alloc(8),
      { bytesRead } = await file.read(bytes, 0, 8, 0);
    if (
      bytesRead !== 8 ||
      bytes.readUInt32LE(0) !== 0xfeedfacf ||
      bytes.readUInt32LE(4) !== 0x100000c
    )
      throw new Error(`Expected thin Darwin arm64 Mach-O: ${path}`);
  } finally {
    await file.close();
  }
}
export async function paths(root: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    result.push(path);
    if (entry.isDirectory()) result.push(...(await paths(path)));
  }
  return result;
}
export async function node_version(root: string): Promise<string> {
  const header = await readFile(join(root, 'include/node/node_version.h'), 'utf8');
  const numbers = ['MAJOR', 'MINOR', 'PATCH'].map((name) =>
    Number(new RegExp(`NODE_${name}_VERSION\\s+(\\d+)`).exec(header)?.[1] ?? NaN),
  );
  if (
    !(numbers[0] === 24 || (numbers[0] === 22 && numbers[1]! >= 18)) ||
    !numbers.every(Number.isSafeInteger)
  )
    throw new Error('Mac runtime needs Node 22.18+ or Node 24.');
  return numbers.join('.');
}
