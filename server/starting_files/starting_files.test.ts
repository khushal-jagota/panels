import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { delete_definition } from '../worker_types/store.ts';
import { read_starting_files, seed_starting_files } from './data.ts';
import { routes } from './routes.ts';

const open_app = async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: fixture_path(database),
    REGULAR_STAFF_TEST_MODE: '1',
  });
  const app = await createApp(config, { database, areas: [{ prefix: '/api', routes }] });
  const send = async (method: 'POST' | 'PATCH' | 'DELETE', address: string, payload?: object) => {
    const answer = await app.inject({ method, url: `/api/starting-files${address}`, payload });
    return { status: answer.statusCode, body: answer.json() };
  };
  const paths = () =>
    database.read(read_starting_files).map((file) => `${file.file_set} ${file.path}`);
  return { database, app, send, paths };
};

test('a person adds, renames, changes and removes any file of a set', async () => {
  const { app, send, paths } = await open_app();
  try {
    const tides = { file_set: 'worker', path: 'guide/tides.md', text: 'Look at the tide.' };
    // The second save repeats one whose answer was lost.
    for (const _ of [1, 2]) expect((await send('POST', '', tides)).status).toBe(200);
    expect((await send('POST', '', { ...tides, text: 'Other words.' })).status).toBe(400);
    const opened = { read_when: '', text: 'Look at the tide.\n' };
    const change = { read_when: 'At the start', edited_from: opened };
    expect((await send('PATCH', '/worker/guide/tides.md', change)).body).toMatchObject({
      read_when: 'At the start',
      text: 'Look at the tide.\n',
    });
    const late = { read_when: 'Never', edited_from: opened };
    expect((await send('PATCH', '/worker/guide/tides.md', late)).status).toBe(409);
    await send('PATCH', '/worker/guide/tides.md', { path: 'sea/Tides and wind.md' });
    await send('POST', '', { ...tides, file_set: 'worker-type:coding', path: 'guide/boats.md' });
    expect(paths()).toEqual(['worker sea/Tides and wind.md', 'worker-type:coding guide/boats.md']);
    expect((await send('DELETE', '/worker/sea/Tides%20and%20wind.md')).status).toBe(200);
    expect((await send('DELETE', '/worker/sea/Tides%20and%20wind.md')).status).toBe(404);
    expect(paths()).toEqual(['worker-type:coding guide/boats.md']);
  } finally {
    await app.close();
  }
});

test('a path that cannot stand in a home is refused', async () => {
  const { app, send, paths } = await open_app();
  try {
    const save = async (file_set: string, path: string) =>
      (await send('POST', '', { file_set, path, text: 'Words.' })).status;
    for (const path of ['../out.md', '/etc/out.md', 'a//b.md', 'worktree/a.md', 'stages', 'a\\b'])
      expect([path, await save('worker', path)]).toEqual([path, 400]);
    expect(await save('everybody', 'a.md')).toBe(400);
    expect(await save('worker-type:no-such-type', 'a.md')).toBe(404);
    expect(await save('worker', 'guide/a.md')).toBe(200);
    expect(await save('worker', 'guide/A.md')).toBe(400);
    // Both sets meet in the home of one Worker, and the other set does not.
    expect(await save('worker-type:coding', 'guide')).toBe(400);
    expect(await save('worker-type:coding', 'guide/a.md')).toBe(200);
    expect(await save('manager', 'guide')).toBe(200);
    expect(paths()).toHaveLength(3);
  } finally {
    await app.close();
  }
});

test('a new Regular Staff starts with a set for each kind of agent, and a deleted type takes its set away', async () => {
  const { app, send, paths, database } = await open_app();
  try {
    database.write(seed_starting_files);
    for (const file_set of ['worker', 'manager', 'chief'])
      expect(paths()).toEqual(
        expect.arrayContaining([`${file_set} AGENTS.md`, `${file_set} guide/your-job.md`]),
      );
    const seeded = paths();
    await send('POST', '', { file_set: 'worker-type:coding', path: 'a.md', text: 'Words.' });
    database.write((tx) => delete_definition(tx, 'coding'));
    expect(paths()).toEqual(seeded);
  } finally {
    await app.close();
  }
});
