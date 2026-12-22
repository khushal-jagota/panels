import { finished } from 'node:stream/promises';
import { Readable } from 'node:stream';
import type { Database } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { ConversationMessageFiles } from '../../conversation/record/message_files.ts';
import type { Principal } from '../../core/contracts.ts';
import type { HomeFileInbox } from '../contracts.ts';
import type { WireTypes } from '../wire.generated.ts';
import { SqliteCommandMailbox } from '../home_mailbox.ts';
import { FileStaging, HomeFiles } from '../home_files.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';

export function file_fixture(database: Database, path: string) {
  const staging = new FileStaging(path, ORIGINAL_MAC_MACHINE_ID),
    mailbox = new SqliteCommandMailbox(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
  const media = new AbortController();
  const authority = (child: WireTypes['ChildReference']): Principal => {
    const row = database.read((sql) =>
      sql.get<{ principal_kind: Principal['kind']; principal_id: string }>(
        'SELECT principal_kind,principal_id FROM executor_child_assignments WHERE executor_incarnation=? AND child_id=? AND conversation_id=? AND closed_at_ms IS NULL',
        [child.executor_incarnation, child.child_id, child.conversation_id],
      ),
    );
    if (!row) throw new PlannerError('agent_forbidden', 'child has no VPS assignment');
    return { kind: row.principal_kind, id: row.principal_id };
  };
  const inbox: HomeFileInbox = {
    upload_staging_root: staging.staging,
    runs: { authority },
    async authorize_upload(upload) {
      const principal = authority(upload.child);
      await staging.file_target(upload.manifest);
      if (principal.kind !== 'ticket' || principal.id !== upload.manifest.owner_id)
        throw new PlannerError('agent_forbidden', 'artifact belongs to another Ticket');
    },
    ticket_file_target: (manifest) => staging.file_target(manifest),
    async store_upload(upload, source, options) {
      await inbox.authorize_upload(upload);
      await staging.store_upload(upload.manifest, source, options);
    },
  };
  const service = new HomeFiles(path, inbox, mailbox, new ConversationMessageFiles(path), {
    signal: media.signal,
  });
  return { service, staging, inbox, mailbox, media };
}
export function held_upload(first: Uint8Array) {
  let enter!: () => void,
    calls = 0,
    returns = 0;
  const entered = new Promise<void>((ready) => {
    enter = ready;
  });
  const chunks = new Readable({ read() {} });
  chunks.push(first);
  const closed = finished(chunks, { cleanup: true }).catch(() => {});
  const iterator = chunks[Symbol.asyncIterator]();
  const next = iterator.next.bind(iterator),
    end = iterator.return!.bind(iterator);
  iterator.next = (...args) => {
    if (++calls === 2) enter();
    return next(...args);
  };
  iterator.return = (...args) => {
    returns++;
    return end(...args);
  };
  chunks[Symbol.asyncIterator] = () => iterator;
  return {
    chunks,
    entered,
    closed,
    get calls() {
      return calls;
    },
    get returns() {
      return returns;
    },
  };
}
