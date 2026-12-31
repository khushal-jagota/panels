import type { MacSourceState, MemoryPage } from '../../server/memory/contracts.ts';
import { api, captureSuccess, expect, openPage, test } from './support/fixtures.ts';

const MAC = { machine_id: 'mac', name: 'Mira’s MacBook', is_away: false };

test('a person connects iMessage, allows it on the Mac, and an away Mac asks for nothing', async ({ serverFactory, newContext }) => {
  const server = await serverFactory({});
  let state: MacSourceState | null = null;
  let saves_during_chat = false;
  const pressed: string[] = [];
  const view = (): MemoryPage => ({
    chat_exports: { mapping: { label: 'ChatGPT', format: 'chatgpt' }, chat_messages: { label: 'Claude', format: 'claude-export' } },
    available: true,
    choices: { enabled: true, only_my_taste: false, suggests_claims: true, saves_during_chat, publish_skills: true, publish_advisor: true, notes_model: null, memory_model: null, days_between_nights: 1, brings_at_start: true, brings_with_messages: true, time_zone: 'UTC', setup_step: null },
    search_service: null, search_key_refused: false, activity: 'on', programs_download: null, night_runs: false, next_night: null, last_night: null, problem: null, agents: [],
    macs: [{ ...MAC, is_away: state?.kind === 'away' }],
    mac_sources: { imessage: state && { machine_id: MAC.machine_id, machine_name: MAC.name, on: true, state }, contacts: null },
    learning: { waiting: 0, set_aside: 0, first_removal: null },
  });
  const context = await newContext();
  await context.route(/\/api\/memory(\/mac-sources\/.*)?(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/memory') {
      saves_during_chat = request.postDataJSON().saves_during_chat;
    } else if (request.method() !== 'GET') {
      pressed.push(`${request.method()} ${new URL(request.url()).pathname} ${request.postData() ?? ''}`.trim());
      state ??= { kind: 'no_access' };
    }
    await route.fulfill({ json: view() });
  });
  await context.route('**/api/memory/sources', (route) => route.fulfill({ json: { accounts: [], links: [] } }));
  const page = await openPage(context, server, '#/settings/self-improving', '[data-settings-row="memory:imessage"]');
  /** The server saw something new on the Mac, and nobody pressed anything here. */
  const server_sees = async (next: MacSourceState) => { state = next; await api.post(server, '/api/projects', { name: next.kind }); };
  const row = page.locator('[data-settings-row="memory:imessage"]');
  const sheet = page.locator('[data-mac-source-sheet]');

  const chat = page.getByRole('switch', { name: 'Save during chats' });
  await expect(chat).toHaveAttribute('aria-checked', 'false');
  await chat.click();
  await expect(chat).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => saves_during_chat).toBe(true);
  await chat.click();
  await expect.poll(() => saves_during_chat).toBe(false);
  await row.getByRole('button', { name: 'Connect iMessage' }).click();
  await expect(sheet).toContainText('All your agents can read your messages');
  expect(pressed).toEqual([]);
  await sheet.getByRole('button', { name: 'Continue' }).click();
  await expect(sheet).toContainText('Full Disk Access');
  await sheet.getByRole('button', { name: 'Open System Settings' }).click();
  await expect(sheet).toContainText('Turn on GBrain Helper.');
  expect(pressed).toEqual(['PUT /api/memory/mac-sources/imessage {"machine_id":"mac"}', 'POST /api/memory/mac-sources/imessage/allow']);
  await captureSuccess(page, 'mac-sources-waits.png');

  await server_sees({ kind: 'ready' });
  await expect(sheet).toContainText('iMessage is connected');
  await sheet.getByRole('button', { name: 'Done' }).click();

  await server_sees({ kind: 'away' });
  await expect(row).toContainText('Mira’s MacBook, away');
  await expect(row.getByRole('switch', { name: 'Learn from iMessage' })).toHaveAttribute('aria-checked', 'true');
  await server_sees({ kind: 'no_access' });
  await expect(row.getByRole('button', { name: 'iMessage, no access. Allow' })).toBeVisible();
  await expect(row.getByRole('switch')).toHaveCount(0);
});
