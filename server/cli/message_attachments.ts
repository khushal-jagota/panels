import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { executor_client_settings } from '../core/environment.ts';
import { is_record } from '../core/records.ts';
import {
  MESSAGE_ATTACHMENT_PATH,
  message_attachment_path,
} from '../message_delivery/attachment_transport.ts';
import {
  repeated_file_name,
  repeated_file_sentence,
} from '../message_delivery/owner_message_files.ts';
import { with_message_attachment } from '../message_delivery/local_attachment.ts';
import { MAX_ATTACHMENT_BYTES } from '../conversation/attachment_policy.ts';
import type { Invocation } from './contracts.ts';
import { CliFailure } from './errors.ts';
import { executor_request, fail_validation, upload_attachment } from './http.ts';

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
        temporary = await mkdtemp(join(tmpdir(), 'panels-attachment-'));
        path = join(temporary, '-');
        await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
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
