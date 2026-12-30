import { workerData } from 'node:worker_threads';
import { createDatabase } from '../core/database/index.ts';
import { answer_requests } from '../core/request_worker.ts';
import { PlannerError } from '../core/contracts.ts';
import { decode_value } from '../executor/protocol_values.ts';
import { prepare_skills, preview_import } from './import_skill.ts';
import { prepare_skill, save_skill } from './personal.ts';
import type { DiscoveryResult, ImportChoice, SavedSkill } from './personal_contracts.ts';
import type { GitHubArchive } from './github_import.ts';

export type ImportRequest =
  | { action: 'preview'; id: string; body: unknown; upload?: Uint8Array; archive?: GitHubArchive }
  | { action: 'refresh' | 'discard'; id: string }
  | { action: 'add'; id: string; body: unknown }
  | {
      action: 'copy';
      computer: string;
      machine_id: string;
      revision: string;
      replace_revision: unknown;
      result: DiscoveryResult & { parts?: Uint8Array[] };
    };
export type ImportReply = { choices: ImportChoice[] } | { saved: SavedSkill[] } | { ok: true };
const database = createDatabase(workerData);
const reviews = new Map<
  string,
  { choices: Awaited<ReturnType<typeof preview_import>>; cleanup: NodeJS.Timeout }
>();
function discard(id: string) {
  clearTimeout(reviews.get(id)?.cleanup);
  reviews.delete(id);
}

// Parse archives and setup copies here. Prepare the complete batch before
// acquiring SQLite's write lock, then check saved revisions in the transaction.
answer_requests<ImportRequest, ImportReply>(async (request) => {
  switch (request.action) {
    case 'preview': {
      const { id, upload, archive, body } = request;
      const choices = await preview_import(
        database,
        undefined,
        upload
          ? {
              ...(body as object),
              upload: Buffer.from(upload.buffer, upload.byteOffset, upload.byteLength),
            }
          : body,
        archive,
      );
      reviews.set(id, { choices, cleanup: setTimeout(() => discard(id), 60 * 60 * 1000).unref() });
      return {
        choices: choices.map((choice) =>
          'error' in choice
            ? choice
            : {
                ...choice,
                attachments: choice.attachments.map(({ path, executable }) => ({
                  path,
                  executable,
                })),
              },
        ),
      };
    }
    case 'discard':
      discard(request.id);
      return { ok: true };
    case 'refresh':
      reviews.get(request.id)?.cleanup.refresh();
      return { ok: true };
    case 'add': {
      const batch = database.read((sql) =>
        prepare_skills(sql, request.body, reviews.get(request.id)?.choices),
      );
      const saved = database.write((tx) => batch.map((item) => save_skill(tx, item)));
      discard(request.id);
      return { saved };
    }
    case 'copy': {
      const { computer, machine_id, revision, replace_revision, result } = request;
      const copy = result.parts
        ? decode_value(
            {
              command_id: 'copy',
              discovery_result: JSON.parse(Buffer.concat(result.parts).toString()),
            },
            'CommandResult',
          ).discovery_result
        : result;
      if (!copy?.text || !copy.files)
        throw new PlannerError(
          'validation',
          copy?.error ?? 'This skill did not arrive in full. Try again.',
        );
      const { text, files, shared_folder } = copy;
      const prepared = database.read((sql) =>
        prepare_skill(
          sql,
          { computer, machine_id, shared_folder },
          text,
          files,
          revision,
          replace_revision,
        ),
      );
      return { saved: [database.write((tx) => save_skill(tx, prepared))] };
    }
  }
});
