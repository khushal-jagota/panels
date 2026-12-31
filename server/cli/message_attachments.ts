import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { executor_client_settings } from '../core/environment.ts';
import { is_record } from '../core/records.ts';
import {
  MESSAGE_ATTACHMENT_PATH,
  message_attachment_path,
} from '../message_delivery/attachment_transport.ts';
import {
  comparison_caption,
  repeated_file_name,
  repeated_file_sentence,
} from '../message_delivery/owner_message_files.ts';
import { with_message_attachment } from '../message_delivery/local_attachment.ts';
import { MAX_ATTACHMENT_BYTES } from '../conversation/attachment_policy.ts';
import { file_inside } from '../files/logic/paths.ts';
import { is_picture } from '../files/page_pictures.ts';
import { line_reference } from '../shared/message_lines.ts';
import { is_page, split_message_pages, written_page } from '../shared/message_pages.ts';
import type { Invocation } from './contracts.ts';
import { CliFailure } from './errors.ts';
import { write_temporary_file } from './temporary_file.ts';
import { executor_request, fail_validation, upload_attachment } from './http.ts';

/** Send ordinary attachments and basename references, which older homes also place in order. */
export function comparison_files(inv: Invocation, message: string, files: readonly string[]) {
  const paths = [...files];
  if (!message.includes('![Compare ')) return { message, paths };
  const folder = inv.environment.REGULAR_STAFF_TICKET_ARTIFACTS_DIR ?? resolve('artifacts');
  const parts = split_message_pages(message, (line) => {
    const ref = line_reference(line);
    if (
      !ref?.image ||
      !comparison_caption(ref.label) ||
      !ref.address.startsWith('artifacts/') ||
      !is_picture(ref.address)
    )
      return null;
    const file = file_inside(folder, ref.address.slice('artifacts/'.length));
    if (!file) return fail_validation(inv, `Picture not found: ${ref.address}`);
    if (!paths.some((path) => resolve(path) === file)) paths.push(file);
    return { line: `![${ref.label}](${basename(file)})` };
  });
  if (!parts.some((part) => typeof part !== 'string' && !is_page(part))) return { message, paths };
  const placed = parts.map((part) =>
    typeof part === 'string' ? part : is_page(part) ? written_page(part.page) : part.line,
  );
  return { message: placed.join('\n'), paths };
}

export async function upload_message_files(
  inv: Invocation,
  target: { kind: string; id: string },
  message_id: string,
  paths: readonly string[],
  any_size = false,
): Promise<string[]> {
  if (!paths.length) return [];
  if (target.kind === 'owner') {
    const repeated = repeated_file_name(paths.map((path) => basename(path)));
    if (repeated !== null) fail_validation(inv, repeated_file_sentence(repeated));
  }
  const machine = executor_client_settings(inv.environment).root;
  const ids = [];
  for (const spec of paths) {
    const filename = basename(spec);
    let temporary: string | undefined;
    try {
      let path = resolve(spec);
      if (spec === '-') {
        const bytes = await inv.stdin();
        if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error('File exceeds the 250 MiB limit.');
        path = await write_temporary_file(tmpdir(), 'panels-attachment-', '-', bytes);
        temporary = dirname(path);
      }
      const result: unknown = machine
        ? await executor_request(inv, 'write', {
            operation: 'message.attach',
            arguments: { target, message_id, path, filename, ...(any_size && { any_size }) },
          })
        : await with_message_attachment(
            path,
            (name, count, chunks) =>
              upload_attachment(
                inv,
                message_attachment_path(
                  MESSAGE_ATTACHMENT_PATH,
                  target,
                  message_id,
                  name,
                  any_size,
                ),
                count,
                chunks,
              ),
            filename,
            any_size,
          );
      if (!is_record(result) || typeof result.upload_id !== 'string' || !result.upload_id)
        throw new Error('Home did not confirm the upload.');
      ids.push(result.upload_id);
    } catch (error) {
      if (error instanceof CliFailure) throw error;
      return fail_validation(
        inv,
        `Could not attach ${filename}. ${String(error instanceof Error ? error.message : error)}`,
      );
    } finally {
      if (temporary !== undefined) await rm(temporary, { recursive: true, force: true });
    }
  }
  return ids;
}
