import { CLI_COMMAND } from '../../cli/command_name.ts';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, json, send } from '../../cli/http.ts';
import { read_json_input } from '../../cli/input.ts';
import { send_page_files } from '../../cli/page_files.ts';
import { is_record } from '../../core/records.ts';

export const REVIEW_PAGE_ROUTE = '/api/managers/chief/review-page';
const CHIEF = { kind: 'chief', id: 'chief' } as const;
const file = (name: string) => join(import.meta.dirname, name);

async function read_page(invocation: Invocation): Promise<Record<string, unknown> | null> {
  const { page, ...rest } = await read_json_input(invocation, invocation.command.path.join(' '));
  if (Object.keys(rest).length || page === undefined || (page !== null && !is_record(page)))
    fail_validation(invocation, 'Provide {"page": {"file": "artifacts/NAME.html"}}.', {
      recovery: `${CLI_COMMAND} review-page guide`,
    });
  return page as Record<string, unknown> | null;
}

export async function run_review_page_command(invocation: Invocation): Promise<CommandResult> {
  const { as_json, out } = invocation.values;
  const response = (data: unknown): CommandResult =>
    emit(data, as_json, json(data, { ensure_ascii: false, indent: 2 }));
  switch (invocation.command.path[1]) {
    case 'guide': {
      const folder = resolve(out ?? (invocation.environment.TMPDIR?.trim() || tmpdir()));
      await mkdir(folder, { recursive: true });
      const start = join(folder, 'review-page.html');
      await copyFile(file('standard_page.html'), start);
      const text = await readFile(file('guide.md'), 'utf8');
      const guide = CLI_COMMAND === 'panels' ? text : text.replace(/`panels /g, '`staff ');
      return emit({ guide, start }, as_json, `${guide}\nThe standard page to start from: ${start}`);
    }
    case 'show':
      return response(await send(invocation, 'GET', REVIEW_PAGE_ROUTE));
    case 'preview': {
      const page = await read_page(invocation);
      if (!page || typeof page.file !== 'string')
        fail_validation(invocation, 'Name the HTML file as page.file.', {
          recovery: `${CLI_COMMAND} review-page guide`,
        });
      return (await import('./preview.ts')).run_review_page_preview(invocation, page);
    }
    case 'save': {
      const page = await read_page(invocation);
      const { files, missing } = await send_page_files(
        invocation,
        CHIEF,
        page && { blocks: [{ type: 'html', file: page.file }] },
      );
      const saved = response(
        await send(invocation, 'PATCH', REVIEW_PAGE_ROUTE, {
          json_body: { page, ...(files && { files }) },
        }),
      );
      return missing.length ? { ...saved, stderr: missing_files(missing) } : saved;
    }
    default:
      throw new Error(`No review-page command for ${invocation.command.path.join(' ')}`);
  }
}

export const missing_files = (missing: readonly string[]) =>
  `The page shows without these files, because they were not found: ${missing.join(', ')}.\n`;
