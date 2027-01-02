import { add_account } from '../../server/agent_accounts/index.ts';
import { save_machine_model_list } from '../../server/conversation/backend_state.ts';
import { TicketModelSnapshots } from '../../server/conversation/snapshot/testing/ticket_models.ts';
import { parse_backend_instance_id } from '../../server/drivers/core/identity.ts';
import { HOME_MACHINE_ID } from '../../server/execution_identity.ts';
import { WAIT_MS, withDatabase, api, expect, expectResponse, test } from './support/fixtures.ts';
import { createConversationTicket, openTicketConversation } from './support/conversation.ts';

const PICKER = '[data-conversation-picker-model]';
const TRIGGER = `${PICKER} [data-conversation-picker-trigger]`;

interface Driver {
  driver_kind: string;
  icon: { url: string; media_type: string };
}

test('test_driver_marks_load_from_the_live_server_routes', async ({ signalServer, newContext }) => {
  const server = signalServer;
  const drivers: Driver[] = (await api.get(server, '/api/drivers')).drivers;
  const snapshots = new TicketModelSnapshots();
  snapshots.backend_models = { codex: ["sample-primary"] };
  for (const driver of drivers) {
    const card = await snapshots.snapshot(parse_backend_instance_id(driver.driver_kind));
    withDatabase(server, (db) => db.write((tx) => save_machine_model_list(tx, HOME_MACHINE_ID, card, card.backend_key)));
  }
  const codex = drivers.find((driver) => driver.driver_kind === 'codex');
  expect(codex).toBeDefined();
  const ticketId = await createConversationTicket(server, 'Draw the driver marks');
  withDatabase(server, (db) => db.write((tx) => tx.run(
    "INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES ('c_saved','claude','sample','/synthetic','full',1)",
  )));
  snapshots.backend_models = { codex: ['office-only'] };
  const office = await snapshots.snapshot(parse_backend_instance_id('codex'));
  withDatabase(server, (db) => db.write((tx) => {
    tx.run("UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json('true')) WHERE machine_id=?", [HOME_MACHINE_ID]);
    const account = add_account(tx, { program: 'codex', name: 'Office', now: 1 });
    save_machine_model_list(tx, HOME_MACHINE_ID, office, account.account_id);
  }));
  const context = await newContext();
  const chipIconUrl = new URL(codex!.icon.url, server.base).href;
  const chipMaskResponse = context.waitForEvent('response', (response) => response.url() === chipIconUrl);
  const page = await openTicketConversation(server, ticketId, context, TRIGGER);
  const chipMask = await chipMaskResponse;
  await expectResponse(chipMask.status(), 200, chipMask);
  expect(chipMask.headers()['content-type']).toBe(codex!.icon.media_type);

  await page.locator(TRIGGER).click();
  const rail = page.locator(`${PICKER} [data-conversation-backend-rail]`);
  await expect(rail.locator('[data-conversation-backend]')).toHaveCount(3);
  await expect(rail.locator('[data-conversation-backend="codex"]')).toBeVisible();
  await expect(rail.locator('[data-conversation-backend="claude"]')).toBeVisible();
  const other = rail.locator('[data-conversation-backend]').filter({ hasText: 'Office' });
  await other.click();
  await expect(other).toHaveAttribute('data-conversation-backend-showing', 'true');
  await expect(page.locator('[data-conversation-picker-choice="office-only"]')).toBeVisible();
  await rail.getByRole('button', { name: 'Show all providers' }).click();
  for (const driver of drivers)
    await expect(rail.locator(`[data-conversation-backend="${driver.driver_kind}"]`)).toHaveCount(1);
  const rows = rail.locator('[data-conversation-backend]');
  await expect.poll(() => rail.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();
  const marks = rows.locator('img');
  await expect(marks).toHaveCount(await rows.count());
  await expect
    .poll(() => marks.evaluateAll((images: HTMLImageElement[]) => images.every((image) => image.complete)), {
      timeout: WAIT_MS,
    })
    .toBe(true);
  const undrawn = await marks.evaluateAll((images: HTMLImageElement[]) =>
    images.filter((image) => image.naturalWidth === 0).map((image) => image.src),
  );
  expect(undrawn).toEqual([]);
});
