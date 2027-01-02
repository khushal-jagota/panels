import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { OWNER, PlannerError } from '../../../core/contracts.ts';
import { decide } from '../../../connections/permissions/logic/decide.ts';
import { failed, NO_ANSWER, type ActionAnswer } from '../../../connections/contracts.ts';
import { gmail } from './index.ts';

const account = 'mailbox';
const caller = { principal: OWNER, conversationId: null };
const draft = {
  attempt: 'one',
  to: [{ address: 'ivy@example.test' }],
  subject: 'Map',
  text: 'Turn left.',
};
const ok = (data: unknown): ActionAnswer => ({ state: 'done', result: { status: 200, data } });
function fixture(path = '') {
  let approved = false;
  const bodies: string[] = [];
  const posts: { raw: string; threadId?: string }[] = [];
  let send: ActionAnswer = ok({ id: 'sent' });
  let found = false;
  let sentMark: string | undefined;
  const service = gmail(
    {
      files: {
        async hand_over(owner, answer) {
          expect(owner).toEqual(OWNER);
          expect(answer).toMatchObject({ state: 'done', result: { fileId: 'local' } });
          return {
            state: 'done',
            result: { fileId: 'local', downloadUrl: '/files/connections/local' },
          };
        },
        open(owner, id) {
          expect([owner, id]).toEqual([OWNER, 'local']);
          return { path, name: 'map.txt' };
        },
        forget(id) {
          expect(id).toBe('local');
          rmSync(path);
        },
      },
      async run(ctx, request) {
        expect(request.account).toBe(account);
        const { endpoint, query, body } = request.input as {
          endpoint: string;
          query: Record<string, string>;
          body: (typeof posts)[number];
        };
        if (body) {
          expect(ctx).toBe(caller);
          posts.push(body);
          return send;
        }
        if (!('built_in' in ctx)) throw Error('Missing read identity');
        const decision = decide(
          {
            dangerous_mode: true,
            account: {
              service: 'gmail',
              service_name: 'Gmail',
              state: 'active',
              permissions: { permission: 'none', custom_base: null, choices: {} },
              scripts: [
                {
                  script_id: approved ? 'people' : 'memory',
                  built_in: true,
                  sha256: null,
                  covers: 'reading',
                },
              ],
            },
          },
          {
            actions: request.tool
              ? [{ tool: request.tool, effect: 'read', description: null }]
              : 'request',
            input: request.input,
            script: ctx,
          },
        );
        if (decision.state !== 'run') throw new PlannerError('agent_forbidden', 'blocked');
        if (request.tool) {
          expect(request.tool).toBe('download_attachment');
          expect(request.input).toEqual({ messageId: 'in', attachmentId: 'file' });
          return {
            state: 'done',
            result: { fileId: 'local', downloadUrl: 'https://connector.example/api/files/local' },
          };
        }
        if (endpoint.endsWith('/profile'))
          return ok({ emailAddress: 'sky@example.test', historyId: '10' });
        if (endpoint.endsWith('/history')) {
          const ids = query.pageToken
            ? ['phone', 'news', 'SPAM', 'TRASH']
            : ['in', 'deleted', 'phone'];
          return ok({
            historyId: '15',
            nextPageToken: query.pageToken ? undefined : 'page',
            history: [{ messagesAdded: ids.map((id) => ({ message: { id } })) }],
          });
        }
        if (endpoint.endsWith('/messages')) {
          if (query.q.startsWith('in:sent {')) {
            expect(query.q).toContain('to:"ivy@example.test"');
            return ok(
              query.pageToken
                ? { messages: [{ id: 'rewritten' }] }
                : { messages: [{ id: 'other' }], nextPageToken: 'next' },
            );
          }
          if (query.q.startsWith('in:sent rfc822msgid:'))
            return ok(found ? { messages: [{ id: 'sent' }] } : {});
          if (query.q.startsWith('rfc822msgid:')) return ok({ messages: [{ id: 'parent' }] });
          expect(query.q).toContain('from:"@northlight.example"');
          expect(query.q).toContain('to:"@northlight.example"');
          expect(query.q).toContain('cc:"@northlight.example"');
          if (!query.q.includes('ivy@example.test')) return ok({ messages: [{ id: 'news' }] });
          expect(query.q).toContain('cc:"ivy@example.test"');
          return ok(
            query.pageToken
              ? {}
              : {
                  messages: [{ id: 'in' }, { id: 'news' }, { id: 'SPAM' }, { id: 'TRASH' }],
                  nextPageToken: 'older',
                },
          );
        }
        if (endpoint.endsWith('/deleted')) return failed('missing', 'Gone', 404);
        const id = endpoint.split('/').at(-1);
        if (query.format === 'full') bodies.push(id!);
        return ok({
          id,
          threadId: 'thread',
          internalDate: '1000',
          labelIds: id === 'phone' ? ['SENT'] : [id],
          payload: {
            mimeType: 'multipart/mixed',
            headers: Object.entries({
              From: id === 'news' ? 'team@northlight.example' : '"Lake, Ivy" <ivy@example.test>',
              To: 'sky@example.test',
              Cc: 'tea@example.test',
              Subject: 'Map',
              'Message-ID': '<map@example.test>',
              'In-Reply-To': '<old@example.test>',
              ...((id === 'rewritten' || id === 'other') && {
                'X-People-Attempt': (id === 'rewritten' && sentMark) || 'different',
              }),
              ...(id === 'news' && { 'List-Unsubscribe': '<mailto:remove@example.test>' }),
            }).map(([name, value]) => ({ name, value })),
            parts: [
              { mimeType: 'text/plain', body: { data: 'SGk' } },
              {
                mimeType: 'text/plain',
                filename: 'map.txt',
                body: { attachmentId: 'file', size: 3 },
              },
              {
                partId: '2',
                mimeType: 'text/plain',
                filename: 'key.txt',
                body: { data: 'eHl6', size: 3 },
              },
            ],
          },
        });
      },
    },
    account,
    caller,
  );
  return {
    service,
    bodies,
    posts,
    approve() {
      approved = true;
    },
    answer(value: ActionAnswer) {
      send = value;
    },
    rewrite(mark: string) {
      sentMark = mark;
    },
    delivered() {
      found = true;
    },
  };
}

test('Memory access does not grant People access. Both reads include newsletters and skip spam and trash.', async () => {
  const f = fixture();
  await expect(f.service.readSince(null)).rejects.toThrow('cannot read');
  f.approve();
  const start = await f.service.readSince(null);
  expect(start).toEqual({ mark: '10', messages: [] });
  const result = await f.service.readSince(start.mark);
  expect(result.mark).toBe('15');
  expect(f.bodies).toEqual(['in', 'phone', 'news']);
  expect(result.messages).toMatchObject([
    {
      direction: 'in',
      from: { name: 'Lake, Ivy', address: 'ivy@example.test' },
      to: [{ role: 'to' }, { role: 'cc' }],
      text: 'Hi',
      answers: 'parent',
      files: [
        { id: 'file', name: 'map.txt', size: 3 },
        { name: 'key.txt', size: 3 },
      ],
    },
    { direction: 'out' },
    { id: 'news', text: 'Hi' },
  ]);
  expect((await f.service.older(['@northlight.example'], null)).messages).toEqual([
    result.messages[2],
  ]);
  const page = await f.service.older(['ivy@example.test', '@northlight.example'], null);
  expect(page.messages).toEqual([result.messages[0], result.messages[2]]);
  expect(await f.service.older(['ivy@example.test', '@northlight.example'], page.next)).toEqual({
    messages: [],
    next: null,
  });
  expect(await f.service.openFile('in', result.messages[0].files[1].id)).toEqual(
    Buffer.from('xyz'),
  );
  expect(f.bodies).toEqual(['in', 'phone', 'news', 'news', 'in', 'news', 'in']);
});
test('People approval gates streamed files larger than the direct response limit', async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'people-file-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'local');
  const f = fixture(path);
  await expect(f.service.openFile('in', 'file')).rejects.toThrow('cannot read');
  f.approve();
  const bytes = Buffer.alloc(22 * 1024 * 1024, 73);
  writeFileSync(path, bytes);
  const result = await f.service.openFile('in', 'file');
  expect(bytes.equals(result)).toBe(true);
  expect(existsSync(path)).toBe(false);
});
test('Replies keep the thread and an uncertain send can be checked without repeating it', async () => {
  const f = fixture();
  f.approve();
  expect(await f.service.write(draft)).toEqual({ state: 'sent', id: 'sent' });
  expect(Buffer.from(f.posts[0].raw, 'base64url').toString()).toContain('Subject: Map');
  f.answer(failed(NO_ANSWER, 'Timeout'));
  const reply = { ...draft, attempt: 'two', answers: 'in' };
  expect(await f.service.write(reply)).toEqual({ state: 'cannot tell' });
  expect(f.posts[1].threadId).toBe('thread');
  const raw = Buffer.from(f.posts[1].raw, 'base64url').toString();
  expect(raw).toContain('In-Reply-To: <map@example.test>');
  expect(raw).toContain('Subject: Re: Map');
  const mark = raw.match(/^X-People-Attempt: (\S+)/im)?.[1];
  expect(mark).toBeTruthy();
  expect(await f.service.isItThere(reply)).toBe('cannot tell');
  f.rewrite(mark!);
  expect(await f.service.isItThere(reply)).toBe('yes');
  expect(f.bodies).toEqual([]);
  f.rewrite('different');
  f.delivered();
  expect(await f.service.isItThere(reply)).toBe('yes');
  expect(f.posts).toHaveLength(2);
  f.answer(failed('invalid', 'Invalid', 400));
  expect(await f.service.write({ ...draft, attempt: 'three' })).toMatchObject({ state: 'refused' });
});
