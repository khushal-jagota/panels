import { Transfers, parts } from '../../transfers.ts';
import { expect, vi } from 'vitest';
import { fixture, worker } from '../../../tests/ticket_fixture.ts';
import { OWNER } from '../../../core/contracts.ts';
import type { MemoryService } from '../../service.ts';
import { PastWork } from '../past_work.ts';
import { LearningQueue } from '../queue.ts';
import { invented } from './invented.ts';
import { hash } from '../checked_set.ts';

const manager = { kind: 'manager', id: 'm_orchard' } as const;
const boss = { kind: 'chief', id: 'chief' } as const;
const note = 'sources/notes/2026-11-01-t-0';
const slug = 'taste/fruit-0';
function home() {
  const database = fixture(),
    queue = new LearningQueue(database);
  const pages = new Map<string, string>(),
    raw = new Map<string, Map<string, unknown>>();
  const backup = vi.fn(async () => {}),
    extract = vi.fn(async () => {}),
    imported = vi.fn(async () => {});
  const memory = {
    ready: { time_zone: 'UTC' },
    import_limit: 1798500000,
    settled: async () => {},
    use_for_learning: async (
      name: string,
      input: {
        slug: string;
        pages: { slug: string; content: string }[];
        content: string;
        data: unknown;
        source: string;
      },
    ) => {
      const reply = (value: unknown, is_error = false) => ({
        text: JSON.stringify(value),
        is_error,
        notices: [],
      });
      const { slug, source } = input;
      const content = pages.get(slug);
      switch (name) {
        case 'get_page':
          return content
            ? reply({ content, revision: hash(content) })
            : reply('page_not_found', true);
        case 'put_pages':
          for (const p of input.pages) pages.set(p.slug, p.content);
          return reply({ state: 'committed' });
        case 'put_page':
          pages.set(slug, input.content);
          break;
        case 'delete_page':
          pages.delete(slug);
          break;
        case 'put_raw_data':
          if (!raw.has(slug)) raw.set(slug, new Map());
          raw.get(slug)!.set(source, input.data);
          break;
        case 'get_raw_data':
          return reply([...(raw.get(slug) ?? [])].map(([source, data]) => ({ source, data })));
        case 'get_backlinks':
          return reply(
            [...pages]
              .filter(([, v]) => v.includes('[[' + slug + ']]'))
              .map(([from_slug]) => ({ from_slug })),
          );
        default:
          throw Error(name);
      }
      return reply({});
    },
  } as unknown as MemoryService;
  const make = () =>
    new PastWork({
      database,
      memory,
      learning: { drain: async () => {}, imported },
      backup,
      extract,
      exclusive: (work) => work(),
      announce: () => {},
    });
  const past = make();
  async function run(action = 'add') {
    past.decide(OWNER, past.view()[0]!.id, action);
    await past.settled();
  }
  return { database, queue, pages, raw, backup, extract, memory, past, make, run, imported };
}

export async function file_past_work() {
  const { past, run, pages, backup, queue, memory, make, extract, imported, raw } = home(),
    input = invented();
  const agent = worker('t_one');
  const current = 'Newer words.\n\n<!-- timeline -->\n\n- Newer line.\n';
  pages.set(slug, current);
  const transfers = new Transfers();
  const part = [...parts(input.files)][0]!;
  const half = part.part.length >> 1;
  const end = { ...part, offset: half, part: part.part.slice(half) };
  expect(
    transfers.receive(agent, { ...part, part: part.part.slice(0, half), last: false }),
  ).toBeNull();
  expect(() => transfers.receive(manager, end)).toThrow();
  expect((await past.preview(agent, transfers.receive(agent, end))).digest).toBe(input.digest);
  await expect(past.preview(agent, input)).rejects.toMatchObject({ code: 'agent_forbidden' });
  await expect(past.preview(manager, { ...input, digest: hash('another') })).rejects.toThrow();
  await expect(past.preview(manager, { ...input, report: '' })).rejects.toThrow();
  const changed = structuredClone(input);

  changed.files['pages/' + slug + '.md'] = Buffer.from('other').toString('base64');
  await expect(past.preview(manager, changed)).rejects.toThrow();
  // A fresh digest cannot make a wrong count or an exposed key safe.
  const wrong = structuredClone(input);
  const manifest = JSON.parse(Buffer.from(wrong.files['manifest.json']!, 'base64').toString());
  manifest.counts.pages++;
  wrong.files['manifest.json'] = Buffer.from(JSON.stringify(manifest)).toString('base64');
  wrong.digest = hash(JSON.stringify(manifest));
  await expect(past.preview(manager, wrong)).rejects.toThrow();
  manifest.counts.pages--;
  const unsafe = 'NAME_API_KEY=OnlyLettersHere';
  manifest.files.push({ path: 'README.md', bytes: unsafe.length, sha256: hash(unsafe) });
  manifest.counts.files++;
  wrong.files['README.md'] = Buffer.from(unsafe).toString('base64');
  wrong.files['manifest.json'] = Buffer.from(JSON.stringify(manifest)).toString('base64');
  wrong.digest = hash(JSON.stringify(manifest));
  await expect(past.preview(manager, wrong)).rejects.toThrow();
  expect(past.view()).toEqual([]);
  await past.preview(manager, input);
  const id = past.view()[0]!.id;
  for (const actor of [agent, boss, manager]) expect(() => past.decide(actor, id, 'add')).toThrow();
  backup.mockRejectedValueOnce(Error('No space'));
  await run();
  expect([...pages]).toEqual([[slug, current]]);
  expect(past.view()[0]?.failed).toBe(true);
  extract.mockImplementationOnce(async () => {
    expect(memory.importing).toBe(true);
    queue.add({ kind: 'ticket', subject_id: 't_new', moment: '1798500001' }, 1798500001);
    throw Error('Stop');
  });
  await run();
  expect(
    queue.ticket_before({ kind: 'ticket', subject_id: 't_0', moment: '1798500010' }).note,
  ).toBeNull();
  expect(past.view()[0]).toMatchObject({ state: 'adding', failed: true });
  const again = make();
  again.resume();
  await again.settled();
  expect(again.view()[0]!.state).toBe('added');
  expect(queue.next(1798500002).map((i) => i.subject_id)).toEqual(['t_new']);
  expect(queue.ticket_before({ kind: 'ticket', subject_id: 't_0', moment: '1798500010' })).toEqual({
    note,
    read_until: 1793570000,
  });
  expect(queue.own_words(note)).toHaveLength(1);
  expect(raw.get(note)?.size).toBe(1);
  expect(imported).toHaveBeenCalledTimes(1);
  expect((await again.preview(manager, input)).items).toBe(0);
  expect(pages.get(slug)).toContain(current);
  expect(pages.get(slug)?.match(/Pick orchard 0/g)).toHaveLength(1);
  pages.set('taste/fruit-1', pages.get('taste/fruit-1') + 'Later edit.');
  again.decide(OWNER, id, 'undo');
  await again.settled();
  expect(pages.get(slug)).toBe(current);
  expect(pages.has(note)).toBe(false);
  expect(raw.get(note)?.get('conversation-1')).toEqual({});
  expect(pages.get('taste/fruit-1')).toContain('Later edit.');
  expect(again.view()[0]?.kept.sort()).toEqual(['sources/notes/2026-11-01-t-1', 'taste/fruit-1']);
}

export async function overlap_with_script() {
  const other = home();
  const { database, queue, past } = other;
  database.write((tx) => {
    tx.run(
      "INSERT INTO learning_work(kind,subject_id,moment,state,created_at,updated_at,note) VALUES('ticket','t_0','1793570000','done',1,1,?)",
      [note],
    );
    tx.run("INSERT INTO learning_notes(note,own_words,not_used) VALUES(?,'[]','[]')", [note]);
  });
  queue.add({ kind: 'ticket', subject_id: 't_1', moment: '1798500001' }, 1798500001);
  expect((await past.preview(manager, invented(3))).items).toBe(1);
  expect(
    queue.ticket_before({ kind: 'ticket', subject_id: 't_0', moment: '1798500010' }).note,
  ).toBe(note);
  const { run, pages } = other;
  queue.add({ kind: 'ticket', subject_id: 't_2', moment: '1798500001' }, 1798500001);
  await run();
  expect(past.view()[0]?.state).toBe('stale');
  expect(pages.size).toBe(0);
}

export async function split_manager_day() {
  const { memory, past, run, queue } = home();
  const input = invented(2);
  const manifest = JSON.parse(Buffer.from(input.files['manifest.json']!, 'base64').toString());
  for (const file of manifest.files) {
    const data = Buffer.from(input.files[file.path]!, 'base64')
      .toString()
      .replaceAll('2026-11-01-t-0', '2026-11-01-m-0')
      .replaceAll('2026-11-01-t-1', '2026-11-02-m-0');
    delete input.files[file.path];
    file.path = file.path
      .replace('2026-11-01-t-0', '2026-11-01-m-0')
      .replace('2026-11-01-t-1', '2026-11-02-m-0');
    const content = file.path.startsWith('learning/')
      ? JSON.stringify({
          ...JSON.parse(data),
          kind: 'day',
          moment: file.path.includes('0.json') ? '2026-11-01' : '2026-11-02',
          subject_id: 'm_0',
        })
      : data;
    file.bytes = Buffer.byteLength(content);
    file.sha256 = hash(content);
    input.files[file.path] = Buffer.from(content).toString('base64');
  }
  input.files['manifest.json'] = Buffer.from(JSON.stringify(manifest)).toString('base64');
  input.digest = hash(JSON.stringify(manifest));
  Object.assign(memory, { import_limit: Date.parse('2026-11-02T12:00Z') / 1000 });
  expect(await past.preview(manager, input)).toMatchObject({ items: 1, from: '2026-11-01' });
  await run();
  queue.add({ kind: 'day', subject_id: 'm_0', moment: '2026-11-02' }, 1798500000);
  expect(queue.next(1798500001).map((w) => w.moment)).toEqual(['2026-11-02']);
}
