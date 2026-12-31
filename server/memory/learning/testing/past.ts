import { Memory } from '../../memory.ts';
import { Transfers, parts } from '../../transfers.ts';
import { expect, vi } from 'vitest';
import { crashed_copy, fixture, fixture_path, worker } from '../../../tests/ticket_fixture.ts';
import { parse_backend_instance_id } from '../../../drivers/core/identity.ts';
import { OWNER } from '../../../core/contracts.ts';
import { MemoryFolder } from '../../folder.ts';
import { MemoryService, type MemoryServiceOptions } from '../../service.ts';
import { PastWork } from '../past_work.ts';
import { LearningQueue } from '../queue.ts';
import { invented, with_file } from './invented.ts';
import { hash } from '../checked_set.ts';

const manager = { kind: 'manager', id: 'm_orchard' } as const;
const boss = { kind: 'chief', id: 'chief' } as const;
const note = 'sources/notes/2026-11-01-t-0';
const slug = 'taste/fruit-0';
function home() {
  const database = fixture(),
    queue = new LearningQueue(database);
  const pages = new Map<string, string>(),
    deleted = new Map<string, string>(),
    raw = new Map<string, Map<string, unknown>>();
  const backup = vi.fn(async () => {}),
    extract = vi.fn(async () => {}),
    imported = vi.fn(async (): Promise<string[]> => []);
  const memory = {
    ready: { time_zone: 'UTC' },
    import_limit: 1798500000,
    settled: async () => {},
    use_for_learning: async (
      name: string,
      input: {
        slug: string;
        include_deleted?: boolean;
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
      const content = pages.get(slug) ?? (input.include_deleted ? deleted.get(slug) : undefined);
      switch (name) {
        case 'get_page':
          return content
            ? reply({ content, revision: hash(content) })
            : reply('page_not_found', true);
        case 'put_pages':
          for (const p of input.pages) {
            if (deleted.has(p.slug)) return reply('restore_first', true);
            pages.set(p.slug, p.content);
          }
          return reply({ state: 'committed' });
        case 'put_page':
          pages.set(slug, input.content);
          break;
        case 'restore_page':
          pages.set(slug, deleted.get(slug)!);
          deleted.delete(slug);
          break;
        case 'delete_page':
          deleted.set(slug, content!);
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
  const drain = vi.fn(async () => {});
  const make = (front = memory, db = database) =>
    new PastWork({
      database: db,
      memory: front,
      learning: { drain, imported },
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
  return {
    drain,
    database,
    queue,
    pages,
    deleted,
    raw,
    backup,
    extract,
    memory,
    past,
    make,
    run,
    imported,
  };
}

export async function file_past_work() {
  const topics = home();
  const other_words = (from: string, to: string) => {
    const set = invented();
    const path = `pages/${slug}.md`;
    const page = Buffer.from(set.files[path]!, 'base64').toString();
    expect(page).toContain(from);
    return with_file(set, path, page.replace(from, to));
  };
  // The words of a remark are not compared with the messages, and they need no quotation marks.
  for (const to of ['“Take all of orchard 0.”', 'They want orchard 0.']) {
    const misquoted = home();
    // A page that changed since gets the remark too.
    misquoted.pages.set(slug, 'Newer words.\n\n<!-- timeline -->\n\n- Newer line.\n');
    await misquoted.past.preview(manager, other_words('“Pick orchard 0.”', to));
    await misquoted.run();
    expect(misquoted.past.view()[0]?.state).toBe('added');
    expect(misquoted.pages.get(slug)).toContain(to);
  }
  await expect(
    topics.past.preview(manager, other_words(`[[${note}]]`, 'A visit')),
  ).rejects.toThrow();
  await topics.past.preview(manager, invented(2, undefined, false, true));
  await topics.run();
  expect(topics.pages.get('wiki/concepts/fruit-0')).toContain('Fresh apples.');
  expect(topics.pages.get('sources/fruit-1')).toContain('Fresh apples.');
  const { database, past, run, pages, backup, queue, memory, make, extract, imported, raw } =
      home(),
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
  const changedNote = structuredClone(input);
  const path = 'pages/' + note + '.md';
  changedNote.files[path] = Buffer.from(
    Buffer.from(changedNote.files[path]!, 'base64')
      .toString()
      .replace('facts_backstop: "off"', 'facts_backstop: "yes"'),
  ).toString('base64');
  await expect(past.preview(manager, changedNote)).rejects.toThrow();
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
  const restarted = home();
  extract.mockImplementationOnce(async () => {
    // Restart from the durable state between the two stores.
    const row = database.read((sql) =>
      sql.get<{ summary: string; plan: string }>(
        'SELECT summary,plan FROM memory_imports WHERE id=?',
        [id],
      ),
    )!;
    restarted.database.write((tx) =>
      tx.run('INSERT INTO memory_imports(id,summary,plan) VALUES(?,?,?)', [
        id,
        row.summary,
        row.plan,
      ]),
    );
    for (const [k, v] of pages) restarted.pages.set(k, v);
    for (const [k, v] of raw) restarted.raw.set(k, new Map(v));
    expect(memory.importing).toBe(true);
    queue.add({ kind: 'ticket', subject_id: 't_new', moment: '1798500001' }, 1798500001);
    throw Error('Stop');
  });
  await run();
  expect(extract).toHaveBeenCalledTimes(2);
  restarted.past.resume();
  await restarted.past.settled();
  expect(restarted.past.view()[0]?.state).toBe('added');
  expect(restarted.queue.own_words(note)).toHaveLength(1);
  expect(restarted.raw.get(note)?.size).toBe(1);
  expect(restarted.pages.get(note)).toBe(
    '---\ntype: source\ntitle: Orchard visit 0\n---\n\nPick orchard 0.\nfacts_backstop: "off"\n',
  );
  expect(restarted.pages.get(slug)).toBe(pages.get(slug));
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
  expect(again.view()[0]?.kept.sort()).toEqual(['Apples 1', 'Orchard visit 1']);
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
  expect(past.view()[0]?.state).toBe('empty');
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
  queue.done({ kind: 'day', subject_id: 'm_0', moment: '2026-11-02' }, 1798500002);
  queue.do_again(Math.floor(Date.now() / 1000) - 1);
  expect(queue.next(Number.MAX_SAFE_INTEGER).map((w) => w.moment)).toEqual(['2026-11-01']);
}

async function stop_during_load(undo: boolean) {
  const { past, run, extract, make, memory, pages, database } = home();
  const preview = await past.preview(manager, invented());
  if (undo) await run();
  const reached = Promise.withResolvers<void>();
  const sealed = Promise.withResolvers<void>();
  extract.mockImplementation(async () => {
    reached.resolve();
    await sealed.promise;
    throw Error('Closed at shutdown');
  });
  const front = Object.assign(memory, { close: async () => sealed.resolve() });
  const system = new Memory(
    front,
    { close: async () => {} } as Memory['learning'],
    {} as Memory['working_text'],
    past,
  );
  past.decide(OWNER, preview.id!, undo ? 'undo' : 'add');
  await reached.promise;
  await system.close({ deadline: performance.now() / 1000 + 40 });
  expect(extract).toHaveBeenCalledTimes(undo ? 2 : 1);
  expect(past.view()[0]?.state).toBe(undo ? 'removing' : 'adding');
  expect(
    database.read((sql) =>
      sql.get("SELECT json_extract(plan,'$.rollback') AS rollback FROM memory_imports"),
    ),
  ).toEqual({ rollback: null });
  extract.mockResolvedValue(undefined);
  const folder = new MemoryFolder(fixture_path(database) + '-restart/home.db');
  const model = { backend_key: parse_backend_instance_id('first'), model_id: null };
  folder.write_choices({
    enabled: true,
    notes_model: model,
    memory_model: model,
    setup_step: null,
    time_zone: 'UTC',
    days_between_nights: 1,
    only_my_taste: false,
    suggests_claims: false,
    saves_during_chat: true,
    brings_at_start: true,
    brings_with_messages: true,
  });
  folder.change_state({ on_since: 1798500000, next_night: '2026-12-29' });
  let available = false;
  let activity = 'off';
  const models = vi.fn(async () => ({ models: available ? {} : null, problem: null }));
  const night = vi.fn();
  const source = Promise.withResolvers<void>();
  const read = vi.fn(() => source.promise);
  const token = Promise.withResolvers<void>();
  const use = vi.fn(async (name: string, input: unknown) => {
    await token.promise;
    return memory.use_for_learning(name, input);
  });
  const service = new MemoryService({
    folder,
    brain: {
      available: true,
      get activity() {
        return activity;
      },
      run: async () => void (activity = 'on'),
      stop: async () => void (activity = 'off'),
      read,
      use,
      use_for_learning: memory.use_for_learning,
      night,
    },
    agents: {
      models,
      options: async () => [{ backend_key: 'other' }],
      start: async () => ({}),
      stop: async () => {},
    },
    search: { stop: async () => {} },
    mac: { settle: async () => {}, macs: () => [], close: () => {} },
    now: () => new Date('2026-12-30T03:00:00Z'),
    agents_work: () => false,
    works_without: () => false,
    announce: () => {},
  } as unknown as MemoryServiceOptions);
  const resumed = make(service);
  const restarted = new Memory(
    service,
    { start: () => {}, close: async () => {} } as Memory['learning'],
    system.working_text,
    resumed,
  );
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    restarted.start();
    await restarted.settled();
    const unfinished = { state: undo ? 'removing' : 'adding', failed: true };
    expect(resumed.view()[0]).toMatchObject(unfinished);
    expect(models).toHaveBeenCalledTimes(1);
    available = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await restarted.settled();
    expect(models).toHaveBeenCalledTimes(2);
    expect(service.ready).toBeTruthy();
    await vi.advanceTimersByTimeAsync(60_000);
    await restarted.settled();
    expect(night).not.toHaveBeenCalled();
    expect(service.importing).toBe(true);
    expect((await service.use(boss, 'put_page', {})).is_error).toBe(true);
    if (undo) {
      await service.change({ enabled: false });
      await restarted.settled();
      expect(service.enabled).toBe(false);
      await service.change({
        enabled: true,
        memory_model: { backend_key: 'other', model_id: null },
      });
      await restarted.settled();
      expect(folder.read_choices()?.memory_model?.backend_key).toBe('other');
    }
    const retry = () => resumed.decide(OWNER, preview.id!, 'retry');
    const pause = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    extract.mockImplementationOnce(async () => {
      pause.resolve();
      await release.promise;
    });
    retry();
    await pause.promise;
    await service.change({ enabled: false });
    await service.change({ enabled: true });
    expect(retry).toThrow();
    release.resolve();
    await restarted.settled();
    expect(resumed.view()[0]).toMatchObject(unfinished);
    retry();
    expect(retry).toThrow();
    await restarted.settled();
    expect(resumed.view()[0]?.state).toBe(undo ? 'removed' : 'added');
    expect(pages.size).toBe(undo ? 0 : 4);
    expect(folder.read_choices()?.saves_during_chat).toBe(true);
    if (!undo) {
      expect(pages.get(slug)?.match(/Pick orchard 0/g)).toHaveLength(1);
      const content = pages.get(slug) + '\nA later edit.';
      const writing = service.use(boss, 'put_page', { slug, content });
      expect(use).toHaveBeenCalledOnce();
      resumed.decide(OWNER, preview.id!, 'undo');
      await new Promise<void>((resolve) => setImmediate(resolve));
      token.resolve();
      expect(pages.size).toBe(4);
      await writing;
      await restarted.settled();
      expect(resumed.view()[0]?.state).toBe('removed');
      expect(pages.get(slug)).toBe(content);
      expect(pages.has(note)).toBe(true);
    } else {
      const next = await resumed.preview(manager, invented());
      const reading = service.reading()!.read({ id: 'mail', from: { pages: [] } });
      expect(read).toHaveBeenCalledOnce();
      resumed.decide(OWNER, next.id!, 'add');
      await new Promise<void>((resolve) => setImmediate(resolve));
      source.resolve();
      expect(pages.size).toBe(0);
      await reading;
      await restarted.settled();
      expect(resumed.view()[0]?.state).toBe('added');
    }
  } finally {
    await restarted.close({ deadline: performance.now() / 1000 + 40 });
    vi.useRealTimers();
  }
}

async function interrupt_preparation(undo: boolean) {
  const pending = home();
  await pending.past.preview(manager, invented());
  if (undo) await pending.run();
  const waiting = Promise.withResolvers<void>();
  const stop = Promise.withResolvers<void>();
  pending.drain.mockImplementationOnce(async () => {
    waiting.resolve();
    await stop.promise;
  });
  const loading = pending.run(undo ? 'undo' : 'add');
  await waiting.promise;
  pending.past.stop();
  stop.resolve();
  await loading;
  const state = undo ? 'removing' : 'adding';
  expect(pending.past.view()[0]?.state).toBe(state);
  expect(pending.backup).toHaveBeenCalledTimes(undo ? 1 : 0);
  const after = pending.make();
  let crash: typeof pending.database | undefined;
  vi.spyOn(pending.memory, 'use_for_learning').mockImplementationOnce(async () => {
    crash = crashed_copy(pending.database);
    throw Error('Page unavailable during preparation');
  });
  after.resume();
  await after.settled();
  expect(after.view()[0]).toMatchObject({ state, failed: true });
  expect(pending.memory.import_read_only).toBe(true);
  expect(pending.memory.importing).toBe(true);
  expect(crash).toBeDefined();
  const restarted = pending.make(pending.memory, crash);
  restarted.resume();
  await restarted.settled();
  expect(restarted.view()[0]?.state).toBe(undo ? 'removed' : 'added');
  expect(pending.backup).toHaveBeenCalledTimes(1);
}

export async function recover_past_work() {
  await interrupt_preparation(false);
  await interrupt_preparation(true);
  await stop_during_load(false);
  await stop_during_load(true);
  const gone = home();
  gone.deleted.set(slug, 'The User deleted this.');
  const checked = await gone.past.preview(manager, invented());
  expect(checked).toMatchObject({ items: 1, deferred: 1 });
  await gone.run();
  expect(gone.past.view()[0]).toMatchObject({ state: 'added', items: 1, deferred: 1 });
  expect(gone.pages.has(slug) || gone.pages.has(note)).toBe(false);
  expect(
    gone.queue.ticket_before({ kind: 'ticket', subject_id: 't_0', moment: '1798500010' }).note,
  ).toBeNull();
  gone.deleted.delete(slug);
  expect((await gone.past.preview(manager, invented())).items).toBe(1);

  const restore = home();
  const copied = Math.floor(Date.now() / 1000) - 1;
  await restore.past.preview(manager, invented());
  await restore.run();
  restore.pages.clear();
  restore.queue.do_again(copied);
  expect(restore.queue.next(copied + 10).map((i) => i.subject_id)).toEqual(['t_0', 't_1']);
  expect(
    restore.queue.ticket_before({ kind: 'ticket', subject_id: 't_0', moment: '1798500010' }).note,
  ).toBeNull();
  const clean = home();
  const input = invented(5);
  for (let pass = 0; pass < 2; pass++) {
    expect(await clean.past.preview(manager, input)).toMatchObject({
      items: 5,
      pages: 5,
      skipped: {},
    });
    await clean.run();
    expect(clean.past.view()[0]?.state).toBe('added');
    expect(clean.pages.size).toBe(10);
    expect(clean.pages.get(slug)?.match(/Pick orchard 0/g)).toHaveLength(1);
    expect(clean.queue.own_words(note)).toHaveLength(1);
    expect(clean.raw.get(note)?.size).toBe(1);
    if (pass === 0) {
      await clean.run('undo');
      expect(clean.past.view()[0]).toMatchObject({ state: 'removed', kept: [] });
      expect(clean.pages.size).toBe(0);
    }
  }
  for (const failUndo of [false, true]) {
    const { past, run, extract, pages, memory, queue } = home();
    const old = '---\ntitle: Orchard\n---\n\nKeep this.';
    pages.set(slug, old);
    await past.preview(manager, invented());
    extract.mockRejectedValueOnce(Error('First')).mockRejectedValueOnce(Error('Second'));
    if (failUndo) extract.mockRejectedValueOnce(Error('Undo stopped'));
    await run();
    expect(extract).toHaveBeenCalledTimes(3);
    if (failUndo) {
      expect(memory.import_read_only).toBe(true);
      expect(past.view()[0]).toMatchObject({ state: 'removing', failed: true });
      await run('retry');
    }
    expect(past.view()[0]?.state).toBe('reversed');
    expect(memory.importing).toBe(false);
    expect([...pages]).toEqual([[slug, old]]);
    expect(
      queue.ticket_before({ kind: 'ticket', subject_id: 't_0', moment: '1798500010' }).note,
    ).toBeNull();
  }
}

export async function shared_pages() {
  const { pages, queue, past, run, extract } = home();
  const input = invented(5);
  const manifest = JSON.parse(Buffer.from(input.files['manifest.json']!, 'base64').toString());
  const read = (name: string) => Buffer.from(input.files[name]!, 'base64').toString();
  const links = read('links.jsonl')
    .split('\n')
    .map((l) => JSON.parse(l));
  const first = links[0].from_page;
  const second = links[1].from_page;
  const third = links[2].from_page;
  const fourth = links[3].from_page;
  const path = (slug: string) => 'pages/' + slug + '.md';
  const before = '---\ntype: taste\ntitle: Older\n---\n\nOlder words.';
  pages.set(third, before);
  pages.set(fourth, before);
  const replacements = new Map<string, string>();
  for (let i = 1; i < 5; i++) {
    const line = read(path(links[i - 1].from_page))
      .trim()
      .split('\n')
      .at(-1)!;
    replacements.set(path(links[i].from_page), read(path(links[i].from_page)) + line + '\n');
    links.push({ from_page: links[i].from_page, to_page: links[i - 1].to_page });
  }
  replacements.set('links.jsonl', links.map((l) => JSON.stringify(l)).join('\n'));
  manifest.counts.links = links.length;
  for (const f of manifest.files) {
    const value = replacements.get(f.path);
    if (!value) continue;
    f.bytes = Buffer.byteLength(value);
    f.sha256 = hash(value);
    if (f.path === path(third) || f.path === path(fourth)) f.base_sha256 = hash(before);
    input.files[f.path] = Buffer.from(value).toString('base64');
  }
  input.files['manifest.json'] = Buffer.from(JSON.stringify(manifest)).toString('base64');
  input.digest = hash(JSON.stringify(manifest));
  const preview = await past.preview(manager, input);
  expect(preview.items).toBe(5);
  queue.add({ kind: 'ticket', subject_id: 't_0', moment: '1798500001' }, 1798500001);
  pages.set(third, before + ' Later correction.');
  await run();
  expect(past.view()[0]).toMatchObject({ state: 'added', items: 4, pages: 4, already: 1 });
  expect(pages.has(first)).toBe(false);
  expect(pages.get(second)).not.toContain('Pick orchard 0.');
  expect(pages.get(second)).toContain('Pick orchard 1.');
  expect(pages.get(third)).toContain('Later correction.');
  expect(pages.get(fourth)).toContain('title: Apples 3');
  expect(past.report(manager, preview.id!)['summary to look at']).toEqual([third]);
  pages.set('taste/joined', pages.get(links[4].from_page)!);
  pages.set(
    fourth,
    pages.get(fourth)!.replace('title: Apples 3', 'title: >-\n  Apples\n  3') +
      '\nSee [[' +
      second +
      ']].',
  );
  await run('undo');
  expect(past.view()[0]?.kept.sort()).toEqual([
    'Apples 3',
    'Orchard visit 2',
    'Orchard visit 3',
    'Orchard visit 4',
  ]);
  expect(pages.get(third)).toBe(before + ' Later correction.');
  expect(pages.has(second)).toBe(false);
  expect(pages.get(fourth)).toContain('See [[' + second + ']].');
  expect(extract).toHaveBeenCalledTimes(2);
  const partial = home();
  await partial.past.preview(manager, input);
  await partial.run();
  // Every note stays. Only the first page needs to return.
  for (const key of [second, third, fourth, links[4].from_page])
    partial.pages.set(key, partial.pages.get(key) + '\n\nKeep my edit.');
  await partial.run('undo');
  expect(partial.pages.has(first)).toBe(false);
  expect(partial.pages.has(note)).toBe(true);
  const reload = await partial.past.preview(manager, input);
  expect(partial.imported).toHaveBeenLastCalledWith(expect.any(Number), [first]);
  expect(reload).toMatchObject({ items: 1, pages: 1, deferred: 0 });
  await partial.run();
  expect(partial.pages.get(second)).toContain('Keep my edit.');
  for (const key of [first, second])
    expect(partial.pages.get(key)?.match(/Pick orchard 0/g)).toHaveLength(1);
  expect(partial.raw.get(note)?.size).toBe(1);
  expect(
    partial.database.read((sql) =>
      sql.get('SELECT count(*) n FROM learning_work WHERE note=?', [note]),
    ),
  ).toEqual({ n: 1 });
  expect((await partial.past.preview(manager, input)).items).toBe(0);
}
