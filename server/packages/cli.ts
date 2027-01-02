import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CommandResult, Invocation } from '../cli/contracts.ts';
import { emit, error_reason, fail_validation, json, send } from '../cli/http.ts';
import { scalar_text } from '../cli/text.ts';
import { is_record } from '../core/records.ts';
import type { ManagerPackageResponse, PackageListResponse, PackageResponse } from './contracts.ts';
import { PACKAGE_GUIDE } from './guide.ts';

async function read_folder(inv: Invocation, folder: string): Promise<unknown> {
  const read = async (path: string): Promise<string> => {
    try {
      return await readFile(join(folder, path), 'utf8');
    } catch (error) {
      return fail_validation(inv, `cannot read ${path} (${error_reason(error)})`, { cause: error });
    }
  };
  const read_json = async (path: string): Promise<unknown> => {
    const source = await read(path);
    try {
      return JSON.parse(source);
    } catch (error) {
      return fail_validation(inv, `${path} is not JSON (${error_reason(error)})`, { cause: error });
    }
  };
  const with_files = async (value: unknown, fill: (entry: { path: string }) => Promise<unknown>) =>
    Array.isArray(value)
      ? Promise.all(
          value.map((entry) =>
            is_record(entry) && typeof entry.path === 'string'
              ? fill(entry as { path: string })
              : entry,
          ),
        )
      : value;
  const main = await read_json('package.json');
  if (!is_record(main)) return main;
  return {
    ...main,
    ...('scripts' in main
      ? {
          scripts: await with_files(main.scripts, async ({ path, ...entry }) => ({
            ...entry,
            source: await read(path),
          })),
        }
      : {}),
    instructions: await with_files(main.instructions, async (entry) => ({
      ...entry,
      text: await read(entry.path),
    })),
    ticket_types: await with_files(main.ticket_types, async ({ path, ...entry }) => ({
      ...entry,
      definition: await read_json(path),
    })),
  };
}
export async function run_package_command(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  const listed = `/api/packages/${encodeURIComponent(v.package_id ?? '')}`;
  switch (inv.command.path[2]) {
    case 'guide':
      return emit({ guide: PACKAGE_GUIDE }, v.as_json, PACKAGE_GUIDE.trimEnd());
    case 'list': {
      const data: PackageListResponse = await send(inv, 'GET', '/api/packages');
      const rows = data.packages.map(
        (row) =>
          `${row.id} · ${row.title}${row.official ? ' · Official' : ''}${row.added_manager_id ? ' · Hired' : ''}\n  ${row.line}`,
      );
      if (data.list_error) rows.push(data.list_error);
      return emit(data, v.as_json, rows.join('\n') || 'No ready Managers.');
    }
    case 'show': {
      const data: PackageResponse = await send(inv, 'GET', listed);
      return emit(data, v.as_json, json(data, { indent: 2 }));
    }
    case 'hire': {
      const data = await send(inv, 'POST', `${listed}/add`, {
        json_body: { zone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      });
      return emit(data, v.as_json, `Hired · ${data.manager.title} · ${data.manager.id}`);
    }
    default: {
      const manager = inv.environment.REGULAR_STAFF_MANAGER_ID;
      if (!manager) return fail_validation(inv, 'Only a Manager can write its own draft.');
      const data: ManagerPackageResponse = await send(
        inv,
        'PUT',
        `/api/managers/${encodeURIComponent(manager)}/package`,
        { json_body: await read_folder(inv, v.folder) },
      );
      const draft = data.draft!;
      return emit(
        data,
        v.as_json,
        `Draft ${scalar_text(data.draft_revision)} saved: "${draft.title}", with ${draft.instructions.length} instructions and ${draft.ticket_types.length} Worker types. Only this Regular Staff installation has it. The User can read it and publish it.`,
      );
    }
  }
}
