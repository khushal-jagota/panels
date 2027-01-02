import Fastify, { type InjectOptions } from 'fastify';
import { expect, test } from 'vitest';
import { routes as action_buttons } from '../action_buttons/routes.ts';
import { routes as agent_access } from '../agent_access/routes.ts';
import { add_first_accounts } from '../agent_accounts/index.ts';
import { routes as agent_accounts } from '../agent_accounts/routes.ts';
import { routes as cloud } from '../cloud/routes.ts';
import { found_connection_routes } from '../connections/found_routes.ts';
import { createConnectionRoutes } from '../connections/routes.ts';
import { registerArea } from '../core/authority/register.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { routes as dangerous_mode } from '../dangerous_mode/routes.ts';
import { routes as machines } from '../machines/routes.ts';
import { routes as packages } from '../packages/routes.ts';
import { personal_skill_routes } from '../skills/personal_routes.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { create, fixture, fixture_path, now } from '../tests/ticket_fixture.ts';
import { routes as worker_settings } from '../worker_settings/routes.ts';
import { create_wrapped_routes } from '../wrapped/routes.ts';
import { routes as chief_changes } from './routes.ts';

type Call = [method: InjectOptions['method'], path: string, body?: object];
const FOR_THE_BOSS_TOO: Call[] = [
  ['POST', '/agent-accounts', { program: 'claude', name: 'Second', present_name: 'First' }],
  ['PATCH', '/agent-accounts/claude', { name: 'First' }],
  ['POST', '/agent-accounts/claude/remove', { new_default: null }],
  ['POST', '/agent-accounts/removal-notices/none/close', {}],
  ['POST', '/managers/m/package/publish', { draft_revision: 1 }],
  ['POST', '/managers/chief/buttons/none/press', { press_id: 'p' }],
  ['POST', '/cloud-computers/none/try-again'],
  ['POST', '/cloud-computers/none/start-new'],
  ['POST', '/cloud-computers/none/delete-with-work', { kept: [], count: 0 }],
  ['POST', '/machines/none/remove'],
  ['POST', '/machines/none/gone', { destination_machine_id: null }],
  ['POST', '/machines/none/logins-ended'],
  ['GET', '/personal-skills'],
  ['GET', '/connections/found'],
  ['GET', '/wrapped?zone=Europe/London'],
  ['POST', '/wrapped/2026-06', { zone: 'Europe/London', agent: 'claude' }],
  ['POST', '/connections/accounts/a/check'],
  ['GET', '/connections/imessage/macs'],
  ['POST', '/connections/imessage/setup', { machine_id: 'm', action: 'status' }],
  ['POST', '/connections/keys', { service: 'imessage', fields: {} }],
  ['PUT', '/connections/old-copies/gmail', { on: true }],
  ['DELETE', '/connections/accounts/a/scripts/b'],
  ['GET', '/chief-changes'],
];
const FOR_THE_USER_ONLY: Call[] = [
  ['PUT', '/dangerous-mode', { enabled: true }],
  ['PUT', '/connections/dangerous-mode', { enabled: true }],
  ['PUT', '/agent-access', { programs: { claude: 'full' } }],
  ['POST', '/connections/cards/c/answer', { answer: 'once' }],
];

// Risk: one check per route decides who has the rights of the User. A route can refuse The Boss, or
// a loose check can let a Manager or a Worker in. No other test reads all these routes together.
test('The Boss has the rights of the User, a Manager and a Worker do not, and approvals stay with the User', async () => {
  const database = fixture();
  const clock = new TestClock(new Date(now * 1000).toISOString());
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: fixture_path(database),
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_FAKE_NOW: '2026-07-04T12:00:00+00:00',
  });
  const app = Fastify();
  installCompatibility(app);
  // Only the check at the door matters here. What stands behind it has its own tests.
  const nothing = {} as never;
  for (const area of [
    action_buttons,
    agent_access,
    agent_accounts,
    chief_changes,
    cloud,
    create_wrapped_routes(nothing),
    createConnectionRoutes(nothing),
    dangerous_mode,
    found_connection_routes(nothing),
    machines,
    packages,
    personal_skill_routes(null),
    worker_settings,
  ])
    registerArea(app, { prefix: '/api', routes: area }, { database, config, clock });
  try {
    const ticket = create(database);
    database.write((tx) => add_first_accounts(tx, 1));
    database.write((tx) => {
      tx.run(
        "INSERT INTO managers(id,title,manager_backend,manager_model,settled,sidebar_position,created_at,updated_at) VALUES('m','Garden','codex','sample-primary',0,0,1,1)",
      );
      for (const [key, conversation] of [
        ['manager_chief', 'c_chief'],
        ['manager_m', 'c_manager'],
        [`ticket_${ticket.id}`, 'c_worker'],
      ] as const) {
        tx.run(
          "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES(?,'codex','sample-primary','/synthetic','full',?)",
          [conversation, now],
        );
        tx.run(
          'INSERT INTO agents(agent_key,conversation_id) VALUES(?,?) ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id',
          [key, conversation],
        );
      }
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', ['c_worker', ticket.id]);
      tx.run('INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES(?,?)', [
        'c_worker',
        ticket.id,
      ]);
    });
    const refused = async ([method, url, payload]: Call, conversation: string) => {
      const response = await app.inject({
        method,
        url: '/api' + url,
        payload,
        headers: launch_headers(database, conversation),
      });
      return response.payload.includes('agent_forbidden');
    };
    for (const call of FOR_THE_BOSS_TOO) {
      const name = `${call[0]} ${call[1]}`;
      expect(await refused(call, 'c_chief'), `The Boss: ${name}`).toBe(false);
      expect(await refused(call, 'c_manager'), `a Manager: ${name}`).toBe(true);
      expect(await refused(call, 'c_worker'), `a Worker: ${name}`).toBe(true);
    }
    for (const call of FOR_THE_USER_ONLY)
      for (const conversation of ['c_chief', 'c_manager', 'c_worker'])
        expect(await refused(call, conversation), `${conversation}: ${call[1]}`).toBe(true);

    // The record names what The Boss did, newest first, and nothing that was refused.
    const record = await app.inject({
      url: '/api/chief-changes',
      headers: launch_headers(database, 'c_chief'),
    });
    const paths = record.json().changes.map(({ path }: { path: string }) => path);
    expect(paths).toContain('/api/agent-accounts');
    expect(paths).not.toContain('/api/dangerous-mode');
  } finally {
    await app.close();
  }
});
