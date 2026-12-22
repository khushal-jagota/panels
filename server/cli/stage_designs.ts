/** Put the HTML file of a design into the record that names it: `"html": "@card.html"`. */
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { is_record } from '../core/records.ts';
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
export async function read_design_files(
  inv: Invocation,
  workflow: { readonly stages?: unknown } | undefined,
): Promise<void> {
  if (!is_record(workflow) || !Array.isArray(workflow.stages)) return;
  const record: string = inv.values.input_json ?? '-';
  const folder = record === '-' ? process.cwd() : dirname(resolve(record));
  for (const { design } of workflow.stages.filter(is_record)) {
    if (!is_record(design) || typeof design.html !== 'string') continue;
    const name = /^@(\S.*)$/.exec(design.html.trim())?.[1];
    const file = name && resolve(folder, name);
    const html = file && (await read(file));
    if (html) design.html = await with_pictures(html.toString('utf8'), dirname(file));
  }
}
