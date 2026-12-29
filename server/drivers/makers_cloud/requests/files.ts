/** The files of the Ticket that a cloud Worker reads and writes. Text only. */
import { constants } from 'node:fs';
import { mkdir, open, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { Outcome } from './read.ts';

export const RESULT_BYTES = 200 * 1024;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const ROUNDS = 10;
/** The text with percent signs and HTML entities read. Null: it hides them in too many rounds. */
function plain(text: string): string | null {
  for (let round = 0; round < ROUNDS; round += 1) {
    const before = text;
    text = text
      .replace(/&#x([0-9a-f]{1,6});?/gi, (all, code: string) => letter(all, parseInt(code, 16)))
      .replace(/&#(\d{1,7});?/g, (all, code: string) => letter(all, Number(code)))
      .replace(/&(?:period|sol|bsol|percnt|amp);/g, (all) => ENTITIES[all]!)
      .replace(/%([0-7][0-9a-f])/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
    if (text === before) return text;
  }
  return null;
}
const ENTITIES: Record<string, string> = {
  ...{ '&period;': '.', '&sol;': '/', '&bsol;': '\\', '&percnt;': '%', '&amp;': '&' },
};
const letter = (all: string, code: number) =>
  code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;

/** A cloud Worker names files only as `artifacts/NAME`. Null: each path of this text is one. */
export async function check_paths(text: string, artifacts: string): Promise<string | null> {
  const read = plain(text);
  if (read === null) return 'The text has percent signs or entities in too many layers.';
  if (/(?:^|[\\/"'(\s=@])\.\.[\\/]/m.test(read))
    return 'A path in the text goes up with "..". Write it as artifacts/NAME.';
  const own = await realpath(artifacts);
  for (const entry of await readdir(own, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const path = join(entry.parentPath, entry.name);
    const target = await realpath(path).catch(() => null);
    if (target === null || !target.startsWith(own + sep))
      return `artifacts/${relative(own, path)} is a link that leads out of the artifacts.`;
  }
  return null;
}
export async function read_text_file(path: string): Promise<string> {
  const { size } = await stat(path);
  if (size > RESULT_BYTES)
    return `Refused: the file has ${size} bytes, and the limit is ${RESULT_BYTES}.`;
  const bytes = await readFile(path);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return 'Refused: the file is not text.';
  }
}
/** Writes all parts so far as one file. A part with the same number replaces the earlier one. */
export async function put_file(
  { artifacts, parts }: { artifacts: string; parts: string },
  name: string,
  number: number,
  text: string,
): Promise<Outcome> {
  if (!NAME.test(name)) return 'Refused: a name has only letters, digits, ".", "_" and "-".';
  if (!Number.isSafeInteger(number) || number < 1) return 'Refused: a part has a number from 1.';
  const folder = join(parts, name);
  await mkdir(folder, { recursive: true });
  const have = async () => new Set(await readdir(folder));
  if (number > 1 && !(await have()).has(String(number - 1)))
    return `Refused: part ${number - 1} is missing.`;
  await writeFile(join(folder, String(number)), text);
  const numbers = await have();
  let content = '';
  // A later part of an earlier file with this name is not in the new one.
  for (let at = 1; at <= number && numbers.has(String(at)); at += 1)
    content += await readFile(join(folder, String(at)), 'utf8');
  const problem = await check_paths(content, artifacts);
  if (problem && /\.(?:html?|css|svg|md)$/i.test(name)) return `Refused: ${problem}`;
  const { O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW } = constants;
  const file = await open(
    join(await realpath(artifacts), name),
    O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW,
    0o644,
  );
  try {
    await file.writeFile(content);
  } finally {
    await file.close();
  }
  return { did: `Saved artifacts/${name}, ${Buffer.byteLength(content)} bytes.` };
}
