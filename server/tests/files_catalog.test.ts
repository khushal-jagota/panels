import { mkdirSync, renameSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { expect, test } from 'vitest';
import { fixture, fixture_path, create } from './ticket_fixture.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { routes } from '../files/routes.ts';
import { list_artifact_entries } from '../files/manager_files.ts';
// The catalog once walked and hashed the whole owner folder on every call, so one large
// Ticket folder held its file list for seconds. HTTP injection proves the route's cost
// follows the listed folder, and that the per-folder revision still sees a nested edit.
test('the file catalog reads one folder, whatever the size of the owner folder', async () => {
  const database = fixture(),
    ticket = create(database),
    db = fixture_path(database);
  const root = join(dirname(db), 'files', 'tickets', ticket.id);
  // About 24k entries in deep repository-shaped folders. The whole-tree catalog took about
  // 1.5 s per call on this; the one-folder catalog takes a few milliseconds.
  for (let repo = 0; repo < 4; repo++)
    for (let pkg = 0; pkg < 100; pkg++) {
      const lib = join(root, 'work', `r${repo}`, 'node_modules', `p${pkg}`, 'dist', 'lib');
      mkdirSync(lib, { recursive: true });
      for (let i = 0; i < 50; i++) writeFileSync(join(lib, `m${i}.js`), '');
    }
  mkdirSync(join(root, 'artifacts', 'site'), { recursive: true });
  mkdirSync(join(root, 'artifacts', 'nested', 'deeper'), { recursive: true });
  writeFileSync(join(root, 'artifacts', 'plan.html'), '');
  writeFileSync(join(root, 'artifacts', 'site', 'index.html'), '');
  writeFileSync(join(root, 'artifacts', 'site', 'asset.png'), '');
  writeFileSync(join(root, 'artifacts', 'nested', 'deeper', 'note.md'), '');
  const prefix = `/files/tickets/${ticket.id}/`;
  database.write((sql) =>
    // Listed files and the page itself are not repeated as links. A file inside the
    // page and a missing deep file are shown as links.
    [
      'artifacts/plan.html',
      'artifacts/site/index.html',
      'artifacts/site/asset.png',
      'artifacts/nested/deeper/later.md',
    ].forEach((path, index) =>
      sql.run('INSERT INTO ticket_artifact_links VALUES (?,?,?,?,?,?,?,?,?)', [
        ticket.id,
        'brief',
        index,
        prefix + path,
        prefix + path,
        null,
        path.split('/').at(-1)!.split('.')[0]!,
        '',
        path.split('.').at(-1)!,
      ]),
    ),
  );
  const config = loadConfig(undefined, { PLAN_DB_PATH: db, PLAN_TEST_MODE: '1' });
  const app = await createApp(config, { database, areas: [{ prefix: '', routes }] });
  const read = async (directory: string) => {
    const response = await app.inject({
      url: `/api/artifact-catalog/ticket/${ticket.id}?directory=${encodeURIComponent(directory)}`,
    });
    expect(response.statusCode).toBe(200);
    return JSON.parse(response.body) as {
      revision: string;
      total: number;
      entries: { path: string; directory: string | null; child_count: number }[];
    };
  };
  try {
    const loop = monitorEventLoopDelay({ resolution: 1 });
    loop.enable();
    const start = performance.now();
    const top = await read('');
    const elapsed = performance.now() - start;
    loop.disable();
    expect(elapsed).toBeLessThan(500);
    expect(loop.max / 1e6).toBeLessThan(100);
    expect(top.entries.map((row) => row.path)).toEqual([
      'artifacts',
      'work',
      'artifacts/site/asset.png',
      'artifacts/nested/deeper/later.md',
    ]);
    // Hold each turn of the main thread for 10 ms, as a busy server does. A walk must not
    // need a turn for each of its 1,600 folders.
    const while_busy = async <T>(walk: () => Promise<T>): Promise<T> => {
      let turns = 0,
        walking = true;
      const busy = () => {
        const held = performance.now();
        while (performance.now() - held < 10);
        turns++;
        if (walking) setImmediate(busy);
      };
      setImmediate(busy);
      const result = await walk().finally(() => (walking = false));
      expect(turns).toBeLessThan(1000);
      return result;
    };
    // 20k nested files, plan, one site, one nested note and two extra links.
    const summary = await while_busy(() =>
      app.inject({ url: `/api/artifact-catalog/ticket/${ticket.id}?count=files` }),
    );
    expect(summary.json()).toEqual({ files: 20005 });
    const artifacts = await read('artifacts');
    expect(artifacts.entries.map((row) => [row.path, row.directory, row.child_count])).toEqual(
      expect.arrayContaining([
        ['artifacts/site/index.html', null, 0],
        ['artifacts/nested', 'artifacts/nested', 1],
      ]),
    );
    expect((await read('artifacts/site')).total).toBe(0);
    const deeper = await read('artifacts/nested/deeper');
    expect(deeper.entries.map((row) => row.path)).toEqual(['artifacts/nested/deeper/note.md']);
    utimesSync(join(root, 'artifacts', 'nested', 'deeper', 'note.md'), 2000, 2000);
    expect((await read('artifacts/nested/deeper')).revision).not.toBe(deeper.revision);
    // The deep linked file appears: the root rows stay the same, but its link row leaves,
    // so the root revision must change for a client that pages the root.
    writeFileSync(join(root, 'artifacts', 'nested', 'deeper', 'later.md'), '');
    const after = await read('');
    expect(after.total).toBe(top.total - 1);
    expect(after.revision).not.toBe(top.revision);
    // A Manager page lists every entry. The large tree moves there, beside one of each kind.
    const manager = join(dirname(db), 'files', 'managers', 'm_one'),
      own = join(manager, 'artifacts');
    mkdirSync(join(own, 'empty'), { recursive: true });
    for (const folder of ['site/deep', 'notes']) mkdirSync(join(own, folder), { recursive: true });
    for (const [path, modified] of [
      ['B.md', 3000],
      ['a.md', 3000],
      ['site/index.html', 1000],
      ['site/deep/late.css', 4000],
      ['notes/old.txt', 2000],
    ] as const) {
      writeFileSync(join(own, path), '');
      utimesSync(join(own, path), modified, modified);
    }
    symlinkSync(join(own, 'a.md'), join(own, 'link.md'));
    const file = (name: string, path: string, modified_at: number) => ({
      name,
      opens: 'artifacts/' + path,
      modified_at,
      children: [],
    });
    const small = [
      file('site', 'site/index.html', 4000),
      file('a.md', 'a.md', 3000),
      file('B.md', 'B.md', 3000),
      {
        name: 'notes',
        opens: null,
        modified_at: 2000,
        children: [file('old.txt', 'notes/old.txt', 2000)],
      },
    ];
    expect(await list_artifact_entries(db, 'm_one')).toEqual(small);
    renameSync(join(root, 'work'), join(own, 'work'));
    const [work, ...rest] = await while_busy(() => list_artifact_entries(db, 'm_one'));
    expect(rest).toEqual(small);
    expect(JSON.stringify(work).split('"opens":"').length - 1).toBe(20000);
  } finally {
    await app.close();
  }
});
