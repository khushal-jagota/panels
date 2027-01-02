import { proposal_text } from './files.ts';
import { clean_text } from '../secrets.ts';
import { createHash } from 'node:crypto';
import { is_record } from '../../core/records.ts';
import { html_path, page_words } from './html.ts';
import type { LearnedPages } from './pages.ts';
import type { QueuedResults } from './queue.ts';

export const result_hash = (label: string, path: string, text: string) =>
  createHash('sha256')
    .update(JSON.stringify([label, path, text]))
    .digest('hex');
export const document_parts = (text: string) => text.match(/[\s\S]{1,64000}/gu) ?? [];
export const document_heading = 'Finished work. Attribute to the document.';

function old_page(point: string) {
  const lines = point.split('\n', 3);
  if (lines[1] !== document_heading || !lines[2]) return null;
  const item = JSON.parse(lines[2]);
  if (
    !is_record(item) ||
    item.page_text ||
    typeof item.path !== 'string' ||
    !html_path(item.path) ||
    typeof item.result !== 'string' ||
    typeof item.part !== 'number' ||
    typeof item.total !== 'number' ||
    typeof item.text !== 'string'
  )
    return null;
  const { path, result, part, total, text, ...metadata } = item;
  return { path, result, part, total, text, metadata };
}
export function has_old_page(points: string[]) {
  return points.some((point) => old_page(point) !== null);
}

// A checkpoint can start in the middle of a script. Only parse a complete page of the same revision.
export async function replace_old_pages(
  points: string[],
  results: QueuedResults,
  pages: LearnedPages,
  note: string,
  filed_html: (path: string) => string[],
) {
  const groups = new Map<string, NonNullable<ReturnType<typeof old_page>>[]>();
  const kept: string[] = [];
  let number = 0;
  for (const point of points) {
    number = Math.max(number, Number(/^### Thing (\d+)/.exec(point)?.[1] ?? 0));
    const page = old_page(point);
    if (!page) {
      kept.push(point);
      continue;
    }
    const key = JSON.stringify([page.metadata.stage, page.result, page.path]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(page);
  }
  const updated = { ...results };
  let originals: unknown[] | undefined;
  for (const group of groups.values()) {
    group.sort((a, b) => a.part - b.part);
    const { path, result, total, metadata } = group[0]!;
    const matches = (candidate: string) => {
      const parts = document_parts(candidate);
      return parts.length === total && group.every((item) => parts[item.part - 1] === item.text);
    };
    // A filed copy can still run scripts that the old packed-data filter damaged.
    let source = '';
    let previous = '';
    for (const html of filed_html(path)) {
      const candidate = clean_text(proposal_text(html));
      const hash = result_hash(result, path, candidate);
      if (Object.values(results).includes(hash) && matches(candidate)) {
        source = html;
        previous = hash;
        break;
      }
    }
    if (!source && group.length === total && group.every((item, i) => item.part === i + 1)) {
      source = group.map((item) => item.text).join('');
    } else if (!source) {
      originals ??= await pages.originals(note);
      const copies = new Map<string, string[]>();
      for (const row of originals) {
        if (!is_record(row) || typeof row.source !== 'string' || !is_record(row.data)) continue;
        const match = /^proposal-(.+)-(\d+)$/.exec(row.source);
        if (
          !match ||
          row.data.path !== path ||
          row.data.label !== result ||
          typeof row.data.text !== 'string'
        )
          continue;
        const key = match[1]!;
        if (!copies.has(key)) copies.set(key, []);
        copies.get(key)![Number(match[2]) - 1] = row.data.text;
      }
      for (const [key, copy] of copies) {
        const candidate = copy.join('');
        if (results[key] && result_hash(result, path, candidate) !== results[key]) continue;
        if (matches(candidate)) {
          source = candidate;
          break;
        }
      }
    }
    if (!source) {
      console.warn('Memory could not recover a complete HTML page for', note);
      continue;
    }
    const words = await page_words(source);
    previous ||= result_hash(result, path, source);
    for (const [key, hash] of Object.entries(results))
      if (hash === previous) updated[key] = result_hash(result, path, words);
    const parts = document_parts(words);
    for (const [i, text] of parts.entries())
      kept.push(
        `### Thing ${++number}\n${document_heading}\n` +
          JSON.stringify({
            ...metadata,
            path,
            result,
            page_text: true,
            part: i + 1,
            total: parts.length,
            text,
          }),
      );
  }
  return { points: kept, results: updated };
}
