/** Between a record that names the HTML of its designs as files, `"html": "@card.html"`, and the HTML. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { is_record } from '../core/records.ts';
import { json } from './http.ts';
import type { Invocation } from './contracts.ts';

const PICTURES: Readonly<Record<string, string>> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};
const read = (file: string) => readFile(file).catch(() => null);

/** A picture beside the HTML file goes into the HTML, so it cannot disappear from an old Ticket. */
async function with_pictures(html: string, folder: string): Promise<string> {
  const sources = /(\bsrc\s*=\s*["']?|url\(\s*["']?)([^"')\s>]+)/gi;
  const pictures = new Map<string, string>();
  for (const [, , name] of html.matchAll(sources)) {
    const media_type = PICTURES[extname(name!).toLowerCase()];
    const bytes = media_type && !name!.includes(':') ? await read(join(folder, name!)) : null;
    if (bytes) pictures.set(name!, `data:${media_type};base64,${bytes.toString('base64')}`);
  }
  return html.replace(
    sources,
    (_, before: string, name: string) => before + (pictures.get(name) ?? name),
  );
}

/** Files count from the folder of the JSON file. The home names each file that it still misses. */
export async function read_design_files(inv: Invocation, stages: unknown): Promise<void> {
  if (!Array.isArray(stages)) return;
  const record: string = inv.values.input_json ?? '-';
  const folder = record === '-' ? process.cwd() : dirname(resolve(record));
  for (const { design } of stages.filter(is_record)) {
    if (!is_record(design) || typeof design.html !== 'string') continue;
    const name = /^@(\S.*)$/.exec(design.html.trim())?.[1];
    const file = name && resolve(folder, name);
    const html = file && (await read(file));
    if (html) design.html = await with_pictures(html.toString('utf8'), dirname(file));
  }
}

/**
 * Write a Worker type with all that it needs: its record, and one HTML file for each design.
 * `worker-type save` takes the record back, also in another Panels.
 */
export async function write_design_files(
  record: Record<string, any>,
  out: string,
  read_design: (sha256: string) => Promise<string>,
  refuse: (message: string) => never,
): Promise<string[]> {
  for (const id of [record.worker_type, ...record.stages.map((stage: { id: string }) => stage.id)])
    if (/[/\\]/.test(id)) refuse(`"${id}" cannot be the name of a file. Nothing was written.`);
  const folder = resolve(out);
  await mkdir(folder, { recursive: true });
  const files: string[] = [];
  const write = async (name: string, content: string) => {
    files.push(join(folder, name));
    await writeFile(files.at(-1)!, content);
  };
  const stages = [];
  for (const stage of record.stages) {
    const html = stage.design?.html;
    if (html) await write(`${stage.id}.html`, await read_design(html));
    stages.push(html ? { ...stage, design: { html: `@${stage.id}.html` } } : stage);
  }
  await write(
    `${record.worker_type}.json`,
    json({ ...record, stages }, { indent: 2, ensure_ascii: false }) + '\n',
  );
  return files.reverse();
}
