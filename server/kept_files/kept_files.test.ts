import { strToU8, zipSync } from 'fflate';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { expect, test } from 'vitest';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import type { RequestIdentity } from '../core/contracts.ts';
import { fixture, fixture_path } from '../tests/ticket_fixture.ts';
import type { Act, Change, WayIn } from '../things/index.ts';
import { kept_files } from './index.ts';

const principal = { kind: 'ticket', id: 't_example' } as const;
const identity: RequestIdentity = {
  principal,
  conversationId: 'chat',
  who: { kind: 'agent', agent: principal, conversation_id: 'chat' },
  for_whom: { kind: 'person', id: 'alice' },
};

function home() {
  const db = fixture();
  const uploads = new AttachmentUploadService(db, fixture_path(db), {
    disk_free_bytes: () => 10 * 1024 ** 3,
  });
  const files = kept_files(db, uploads, () => way, new ChildProcesses());
  const way: Pick<WayIn, 'change'> = {
    async change(act: Act, changes: readonly Change[]) {
      const own = changes as Change<string>[];
      const [answer] = await files.writer.check(act.by, own);
      expect(answer).toEqual({ is: 'clear' });
      const result = db.write((tx) => files.writer.write(tx, act, own));
      expect(result.lines[0]?.what).toBe('made');
      return new Map([[0, { is: 'saved' as const, things: result.things }]]);
    },
  };
  async function send(body: string | Buffer, filename = 'draft.txt') {
    const source = uploads.reserve(principal, {
      destination: { kind: 'ticket', id: principal.id, expected_conversation_id: null },
      filename,
      byte_count: Buffer.byteLength(body),
    });
    return uploads.transfer(source.upload_id, Readable.from([Buffer.from(body)]));
  }
  return { db, uploads, files, send };
}

test('a remote upload outlives chat cleanup and a new version cannot replace its bytes or words', async () => {
  const { db, uploads, files, send } = home();
  const first = await send('violet');
  await expect(
    files.keep({ ...identity, principal: { ...principal, id: 't_other' } }, first, first.filename),
  ).rejects.toThrow('someone else');
  const file = await files.keep(identity, first, first.filename);
  const next = await files.keep(identity, await send(''), first.filename);
  uploads.recover_and_cleanup();
  expect(next.id).not.toBe(file.id);
  const viewer = identity.for_whom!;
  expect(await text(files.open(viewer, next.id)!.bytes)).toBe('');
  const opened = files.open(viewer, file.id, { start: 1, end: 3 })!;
  expect(await text(opened.bytes)).toBe('iol');
  expect(opened.file).toMatchObject({
    byte_count: 6,
    kept_by: { who: identity.who, for_whom: viewer },
  });
  expect(db.read((sql) => files.kind.words(sql, viewer, file.id)?.text)).toEqual([
    { part: null, words: 'violet' },
  ]);
});

test('undo can bring a file back until the bin forgets it', async () => {
  const { db, files, send } = home();
  const { id } = await files.keep(identity, await send('orchid'), 'draft.txt');
  const viewer = identity.who;
  const about = [{ kind: 'file', id, part: null, field: null }];
  const move = (bin: boolean) =>
    db.write((tx) =>
      files.writer.write(tx, { id: 'move', by: identity }, [
        {
          number: 0,
          writer: 'file',
          about,
          saw: bin ? id : null,
          wants: bin ? null : id,
        },
      ]),
    );
  move(true);
  expect(files.open(viewer, id)).toBeNull();
  expect(move(false).lines[0]?.what).toBe('brought_back');
  expect(await text(files.open(viewer, id)!.bytes)).toBe('orchid');
  move(true);
  await files.kind.forget(viewer, [id]);
  expect(move(false).stopped.get(0)?.is).toBe('stays');
});

test('a compressed Word document reaches search through its last paragraph', async () => {
  const { db, files, send } = home();
  const paragraphs = Array.from(
    { length: 40000 },
    (_, i) => `<w:p><w:r><w:t>Field notes between the two islands ${i}</w:t></w:r></w:p>`,
  ).join('');
  const docx = zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`,
    ),
  });
  const source = await send(Buffer.from(docx), 'notes.docx');
  const file = await files.keep(identity, source, source.filename);
  const words = db.read((sql) => files.kind.words(sql, identity.who, file.id)?.text[0]?.words);
  expect(words).toContain('Field notes between the two islands 39999');
});
