import { CLI_COMMAND } from '../../cli/command_name.ts';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, json, send } from '../../cli/http.ts';
import { read_json_input } from '../../cli/input.ts';
import { send_page_files } from '../../cli/page_files.ts';

const response = (data: unknown, as_json: boolean): CommandResult =>
  emit(data, as_json, json(data, { ensure_ascii: false, indent: 2 }));
function route(invocation: Invocation): string {
  const values = invocation.values;
  if (!!values.chief === (values.manager_id != null)) {
    fail_validation(invocation, 'Use exactly one of --manager ID or --chief.', {
      recovery: `${CLI_COMMAND} page --help`,
    });
  }
  const manager = encodeURIComponent(values.chief ? 'chief' : (values.manager_id ?? '')).replace(
    /[!'()*]/g,
    (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `/api/managers/${manager}/page`;
}

export async function run_page_command(invocation: Invocation): Promise<CommandResult> {
  const as_json = invocation.values.as_json;
  const path = invocation.command.path.join(' ');
  switch (path) {
    case 'page schema': {
      const { default: page_guidance } = await import('./guidance.json', {
        with: { type: 'json' },
      });
      const guide =
        CLI_COMMAND === 'panels'
          ? page_guidance
          : JSON.parse(
              JSON.stringify(page_guidance).replace(/\bpanels (?=ticket|page|dataset)/g, 'staff '),
            );
      return response(guide, as_json);
    }
    case 'page preview':
      return (await import('./preview.ts')).run_page_preview(invocation);
    case 'page show':
      return response(await send(invocation, 'GET', route(invocation)), as_json);
    case 'page edit': {
      const target = route(invocation);
      const body = await read_json_input(invocation, 'page edit');
      if (
        !Object.hasOwn(body, 'page') ||
        Object.keys(body).some((key) => !['page', 'expected_revision'].includes(key))
      ) {
        fail_validation(
          invocation,
          'Provide page and optional expected_revision. Use null to clear the holder document.',
          {
            recovery: `${CLI_COMMAND} page schema`,
          },
        );
      }
      const { chief, manager_id } = invocation.values;
      const { files, missing } = await send_page_files(
        invocation,
        chief ? { kind: 'chief', id: 'chief' } : { kind: 'manager', id: manager_id },
        body.page,
      );
      const json_body = files ? { ...body, files } : body;
      const saved = response(await send(invocation, 'PATCH', target, { json_body }), as_json);
      return missing.length
        ? {
            ...saved,
            stderr: `The HTML shows without these files, because they were not found or are not files of its owner: ${missing.join(', ')}.\n`,
          }
        : saved;
    }
    default:
      throw new Error(`No page command handler for ${path}`);
  }
}
