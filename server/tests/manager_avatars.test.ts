import Fastify, { type FastifyRequest } from 'fastify';
import { expect, test } from 'vitest';
import { fixture, fixture_path, now } from './ticket_fixture.ts';
import { OWNER } from '../core/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { routes as manager_routes } from '../managers/routes.ts';
import { routes as worker_settings_routes } from '../worker_settings/routes.ts';
import { create_manager, delete_manager_rows, set_manager_settled } from '../managers/data.ts';
import { capture, providers } from '../resource_versions/registry.ts';
import { MANAGER_COLOURS, next_manager_colour } from '../managers/logic/avatar.ts';
import { parse_colour } from '../managers/logic/avatar_choice.ts';
import type { AvatarsResponse } from '../managers/contracts.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());

// An avatar edit must not move a settled Manager in the recent-first Settled list.
test('Manager defaults spread and stay; owner choices and resets reach the one avatar read', async () => {
  const database = fixture();
  database.write((tx) =>
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-primary',NULL)",
    ),
  );
  const create = (title: string, project_id = 'project_vylo') =>
    database.write((tx) => create_manager(tx, { title, project_id, clock })).id;
  const a = create('Apple'),
    b = create('Birch', 'project_other'),
    c = create('Cedar');
  database.write((tx) => delete_manager_rows(tx, b, now));
  const d = create('Daisy', 'project_other');
  database.write((tx) => set_manager_settled(tx, c, { settled: true, principal: OWNER, clock }));

  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  for (const routes of [manager_routes, worker_settings_routes])
    registerArea(app, { prefix: '/api', routes }, { database, config, clock });
  const avatars = async () => {
    const response = await app.inject('/api/avatars');
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as AvatarsResponse;
  };
  const revision = () =>
    database.read((sql) => capture(providers, sql, {} as FastifyRequest, '/api/avatars')!.revision);
  try {
    const centurion = { character: 'centurion', eyes: 'deadpan' };
    const chief = {
      avatar: centurion,
      avatar_default: centurion,
      colour: 'colour-steel',
      colour_default: 'colour-steel',
    };
    const wizard = { character: 'wizard', eyes: 'round' };
    const racer = { character: 'racer', eyes: 'worried' };
    const toadstool = { character: 'toadstool', eyes: 'stern' };
    expect(await avatars()).toEqual({
      chief,
      managers: [
        {
          id: a,
          black_and_white: false,
          settled: false,
          avatar: wizard,
          avatar_default: wizard,
          colour: 'colour-1',
          colour_default: 'colour-1',
        },
        {
          id: c,
          black_and_white: false,
          settled: true,
          avatar: racer,
          avatar_default: racer,
          colour: 'colour-2',
          colour_default: 'colour-2',
        },
        {
          id: d,
          black_and_white: false,
          settled: false,
          avatar: toadstool,
          avatar_default: toadstool,
          colour: 'colour-14',
          colour_default: 'colour-14',
        },
      ],
    });

    const used = MANAGER_COLOURS.map((colour) => (colour === 'colour-13' ? 'colour-9' : colour));
    expect(next_manager_colour([...used, 'colour-10'])).toBe('colour-14');
    const before = revision();
    const updated_at = () =>
      database.read(
        (sql) =>
          sql.get<{ updated_at: number }>('SELECT updated_at FROM managers WHERE id=?', [c])!
            .updated_at,
      );
    const settled_at = updated_at();
    clock.set(new Date((now + 60) * 1000).toISOString());
    const ghost = { character: 'ghost', eyes: 'joy' };
    const chosen = await app.inject({
      method: 'PATCH',
      url: `/api/managers/${c}`,
      payload: { avatar: ghost, colour: 'colour-1' },
    });
    expect(chosen.statusCode, chosen.body).toBe(200);
    expect((await avatars()).managers[1]).toEqual({
      id: c,
      black_and_white: false,
      settled: true,
      avatar: ghost,
      avatar_default: racer,
      colour: 'colour-1',
      colour_default: 'colour-2',
    });
    expect(revision()).not.toBe(before);
    expect(updated_at()).toBe(settled_at);
    for (const colour of ['colour-17', 'colour-0', 2]) {
      const bad = await app.inject({
        method: 'PATCH',
        url: `/api/managers/${c}`,
        payload: { avatar: null, colour },
      });
      expect(bad.json().error.code).toBe('validation');
    }
    for (const avatar of [
      { character: 'dragon', eyes: 'joy' },
      { character: 'ghost', eyes: 'sleepy' },
      { character: 'ghost' },
      { character: 'ghost', eyes: 'joy', hat: 'top' },
      'ghost',
    ]) {
      const refused = await app.inject({
        method: 'PATCH',
        url: `/api/managers/${c}`,
        payload: { avatar },
      });
      expect(refused.json().error.code, JSON.stringify(avatar)).toBe('validation');
    }
    expect((await avatars()).managers[1].avatar).toEqual(ghost);
    const reset = await app.inject({
      method: 'PATCH',
      url: `/api/managers/${c}`,
      payload: { avatar: null, colour: null },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    expect((await avatars()).managers[1]).toMatchObject({ avatar: racer, colour: 'colour-2' });

    // The iPhone app and older clients send only the avatar and the colour.
    const edit = (payload: Record<string, unknown>) =>
      app.inject({ method: 'PATCH', url: `/api/managers/${c}`, payload });
    const colour_revision = revision();
    expect((await edit({ black_and_white: true })).statusCode).toBe(200);
    expect(revision()).not.toBe(colour_revision);
    expect(updated_at()).toBe(settled_at);
    for (const payload of [
      { avatar: ghost, colour: 'colour-4' },
      { avatar: null, colour: null },
    ]) {
      expect((await edit(payload)).statusCode).toBe(200);
      expect((await avatars()).managers.map((row) => row.black_and_white)).toEqual([
        false,
        true,
        false,
      ]);
    }
    expect((await edit({ black_and_white: 1 })).json().error.code).toBe('validation');
    expect((await edit({ black_and_white: false })).statusCode).toBe(200);
    expect((await avatars()).managers[1].black_and_white).toBe(false);

    const patch = (payload: Record<string, unknown>) =>
      app.inject({ method: 'PATCH', url: '/api/managers/chief', payload });
    const flare = { character: 'flare', eyes: 'spark' };
    const chief_choice = await app.inject({
      method: 'PATCH',
      url: '/api/managers/chief',
      payload: { avatar: flare, colour: 'colour-4' },
    });
    expect(chief_choice.statusCode, chief_choice.body).toBe(200);
    expect(chief_choice.json()).toEqual({ ...chief, avatar: flare, colour: 'colour-4' });
    for (const payload of [
      { avatar: { character: 'flare', eyes: 'x' } },
      {},
      { avatar: null, x: 1 },
    ])
      expect((await patch(payload)).json().error.code).toBe('validation');
    expect((await avatars()).chief.avatar).toEqual(flare);
    expect((await patch({ avatar: flare, colour: 'colour-gold' })).json().colour).toBe(
      'colour-gold',
    );
    expect((await patch({ avatar: null, colour: null })).json()).toEqual(chief);
    expect((await avatars()).chief).toEqual(chief);
    await patch({ avatar: null, colour: 'colour-3' });
    const e = create('Elm');
    expect((await avatars()).managers.find((row) => row.id === e)?.colour).toBe('colour-2');
    await patch({ avatar: null, colour: null });
    const f = create('Fern');
    expect((await avatars()).managers.find((row) => row.id === f)?.colour).toBe('colour-3');

    // Old homes can hold a retired colour as a default, a choice, or the Chief's colour, and older
    // clients can still send one.
    for (const [sent, shown] of [
      ['colour-7', 'colour-13'],
      ['colour-9', 'colour-13'],
      ['colour-10', 'colour-1'],
      ['colour-11', 'colour-5'],
      ['colour-gold', 'colour-gold'],
      ['colour-steel', 'colour-steel'],
      ['colour-14', 'colour-14'],
      ['colour-15', 'colour-15'],
      ['colour-16', 'colour-16'],
    ] as const) {
      database.write((tx) => {
        tx.run('UPDATE managers SET colour_default=? WHERE id=?', [sent, a]);
        tx.run('UPDATE managers SET colour=? WHERE id=?', [sent, c]);
        tx.run("UPDATE managers SET colour=? WHERE id='chief'", [sent]);
      });
      const saved = await avatars();
      expect(saved.managers[0]).toMatchObject({ id: a, colour: shown, colour_default: shown });
      expect(saved.managers[1]).toMatchObject({ id: c, colour: shown, colour_default: 'colour-2' });
      expect(saved.chief).toEqual({ ...chief, colour: shown });
      expect(parse_colour(sent)).toBe(shown);
    }
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/managers/${c}`,
      payload: { colour: 'colour-10' },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect((await avatars()).managers[1].colour).toBe('colour-1');
  } finally {
    await app.close();
  }
});
