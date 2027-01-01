import type { AllowAgain, ConnectionAccount } from '../../server/shared/connections.ts';
import type { MachineRemovalView } from '../../server/machines/contracts.ts';
import type { MemoryAccount } from '../../server/memory_sources/contracts.ts';
import type { MemoryPage } from '../../server/memory/contracts.ts';
import { captureSuccess, expect, openPage, test } from './support/fixtures.ts';

const MAC = { machine_id: 'mac', name: 'Mira’s MacBook', is_away: false };

test('a person connects iMessage once, and both pages show the same Mac', async ({ serverFactory, newContext }) => {
  const server = await serverFactory({});
  const access = { disk: false, contacts: false, automation: true };
  let connected = false, sending = false, away = false, learns = false, learns_contacts = false, saves_during_chat = false;
  let again: () => AllowAgain | undefined = () => undefined;
  const sent: unknown[] = [];
  const mac = () => ({ ...MAC, is_away: away, access: { disk: access.disk, contacts: access.contacts }, sending, allow_again: again() });
  const accounts = (): ConnectionAccount[] => connected ? [{
    account_id: 'one', service: 'imessage', service_name: 'iMessage', name: null, auth_type: 'custom_credential', permission: 'changes', state: 'active', stopped_at: null, updated_at: 1, scripts: [], disconnect_note: null, mac: mac(),
  } as ConnectionAccount] : [];
  const sources = () => ({ links: [], accounts: accounts().map((account) => ({
    account_id: account.account_id, service: 'imessage', service_name: 'iMessage', name: null, state: 'active', learns, needs_sign_in: false, unreadable: false, failed_items: null, channels: null, calendars: null, mac: { ...mac(), learns_contacts },
  }) as MemoryAccount) });
  const view = (): MemoryPage => ({
    chat_exports: { mapping: { label: 'ChatGPT', format: 'chatgpt' }, chat_messages: { label: 'Claude', format: 'claude-export' } },
    available: true,
    choices: { enabled: true, only_my_taste: false, suggests_claims: true, saves_during_chat, publish_skills: true, publish_advisor: true, notes_model: null, memory_model: null, days_between_nights: 1, brings_at_start: true, brings_with_messages: true, time_zone: 'UTC', setup_step: null },
    search_service: null, search_key_refused: false, activity: 'on', programs_download: null, night_runs: false, next_night: null, last_night: null, problem: null, agents: [],
    macs: [], mac_sources: null,
    learning: { waiting: 0, set_aside: 0 },
  });
  const context = await newContext();
  await context.route(/\/api\/memory(\?.*)?$/, async (route) => {
    if (route.request().method() === 'PUT') saves_during_chat = route.request().postDataJSON().saves_during_chat;
    await route.fulfill({ json: view() });
  });
  await context.route('**/api/memory/sources', async (route) => {
    if (route.request().method() === 'PATCH') {
      const change = route.request().postDataJSON();
      sent.push(change);
      learns = change.learns ?? learns;
      learns_contacts = change.learns_contacts ?? learns_contacts;
    }
    await route.fulfill({ json: sources() });
  });
  await context.route(/\/api\/connections(\?.*)?$/, (route) => route.fulfill({ json: { accounts: accounts(), cloud_accounts: [] } }));
  await context.route(/\/api\/connections\/imessage\/macs/, (route) => route.fulfill({ json: [{ ...MAC, sending }] }));
  await context.route('**/api/connections/imessage/setup', async (route) => {
    const { action } = route.request().postDataJSON();
    // The person allows the contacts at once, and turns on Full Disk Access between two presses.
    if (action === 'contacts') access.contacts = true;
    await route.fulfill({ json: { access, helper: 'Regular Staff Messages Helper' } });
    if (action === 'disk') access.disk = true;
  });
  await context.route('**/api/connections/keys', async (route) => {
    const { fields } = route.request().postDataJSON();
    sent.push(fields);
    connected = true;
    sending ||= fields.sending === 'true';
    await route.fulfill({ json: accounts()[0] });
  });
  const page = await openPage(context, server, '#/settings/self-improving', '[data-settings-row="memory:imessage"]');
  const row = page.locator('[data-settings-row="memory:imessage"]');
  const contacts = page.locator('[data-settings-row="memory:contacts"]');
  const sheet = page.locator('[data-connect-sheet]');

  const chat = page.getByRole('switch', { name: 'Save during chats' });
  await expect(chat).toHaveAttribute('aria-checked', 'false');
  await chat.click();
  await expect(chat).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => saves_during_chat).toBe(true);
  await chat.click();
  await expect.poll(() => saves_during_chat).toBe(false);

  await row.getByRole('button', { name: 'Connect iMessage' }).click();
  await expect(sheet).toContainText('All your agents can read what you allow');
  // macOS allowed sending before. That alone gives no agent the right to send.
  await expect(sheet.getByRole('button', { name: 'Allow sending' })).toBeVisible();
  expect(sent).toEqual([]);
  await sheet.getByRole('button', { name: 'Allow reading' }).click();
  await expect(sheet).toContainText('Drag Regular Staff Messages Helper');
  await captureSuccess(page, 'mac-sources-waits.png');
  await sheet.getByRole('button', { name: 'Check again' }).click();
  await expect(sheet).toContainText('Self-improving staff now learns from it.');
  await expect(sheet.getByRole('button', { name: 'Allow sending' })).toBeVisible();
  expect(sent).toEqual([{ machine_id: 'mac' }, { account_id: 'one', learns: true }]);
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(row.getByRole('switch', { name: 'Learn from iMessage' })).toHaveAttribute('aria-checked', 'true');

  await contacts.getByRole('button', { name: 'Apple Contacts, no access. Allow' }).click();
  await sheet.getByRole('button', { name: 'Allow names' }).click();
  await expect(sheet).toContainText('Self-improving staff now learns from it.');
  expect(sent.slice(2)).toEqual([{ account_id: 'one', learns_contacts: true }]);
  await sheet.getByRole('button', { name: 'Done' }).click();

  const connection = page.locator('[data-connection-row="imessage"]');
  for (const state of ['connected', 'no access', 'away']) {
    away = state === 'away';
    access.disk = state === 'connected';
    const words = state === 'away' ? 'Mira’s MacBook, away' : 'Mira’s MacBook';
    await page.goto(`${page.url().split('#')[0]}#/settings/self-improving`);
    await page.reload();
    await expect(row).toContainText(words);
    await expect(row.getByRole('button', { name: 'iMessage, no access. Allow' })).toHaveCount(state === 'no access' ? 1 : 0);
    await page.goto(`${page.url().split('#')[0]}#/settings/connections`);
    await page.reload();
    await expect(connection).toContainText(words);
    await expect(connection.getByRole('button', { name: 'iMessage, no access. Allow' })).toHaveCount(state === 'no access' ? 1 : 0);
  }

  // macOS forgets each right when the Mac gets the new name. The button leads to the page of the Mac.
  away = false;
  const rights = [{ right: 'sending', state: 'missing' }, { right: 'disk', state: 'missing' }] as AllowAgain['rights'];
  const waiting = () => rights.some(({ state }) => state !== 'allowed');
  again = () => waiting() ? { known: true, rights } : undefined;
  await context.route('**/api/machines/mac/removal', (route) => route.fulfill({ json: { machine: {
    machine_id: 'mac', name: MAC.name, platform: 'darwin', is_home: false, joined: true, available: true, last_seen_at_ms: Date.now(), works_alone: null, logins: [], had_server: false, work: [], destinations: [], check: null,
  } satisfies MachineRemovalView } }));
  await context.route('**/api/connections/imessage/allow-again/mac', (route) => route.fulfill({ json: {
    waits: waiting() ? { name: MAC.name, is_away: false, messages: { known: true, rights }, folders: [] } : null,
  } }));
  await page.reload();
  await expect(page.getByText('Your agents cannot use it')).toBeVisible();
  await connection.getByRole('button', { name: 'iMessage, stopped. Allow again' }).click();
  const read = page.locator('[data-settings-row="allow-again:disk"]');
  await read.getByRole('button', { name: 'Open settings' }).click();
  await expect(read).toContainText('Look at Mira’s MacBook now.');
  await captureSuccess(page, 'mac-allow-again.png');
  // The person allows it on the Mac, and nobody presses anything here.
  rights[1]!.state = 'allowed';
  await expect(read).toContainText('Allowed');
  await expect(page.locator('[data-settings-row="allow-again:sending"]').getByRole('button')).toBeVisible();
  rights[0]!.state = 'allowed';
  await expect(read).toHaveCount(0);
});
