/** An invented email goes from its Review card to the stand-in that takes the place of Gmail. */
import { expect, openReviewPass, test, WAIT_MS } from './support/fixtures.ts';
import { getJson, post } from './support/conversation.ts';

const CARD = '[data-deck-item]:not([data-deck-leaving])';

test('an email leaves on a press of Send and never on a key', async ({ serverFactory, newContext }) => {
  const server = await serverFactory({
    host: 'test_host',
    environment: { PANELS_TEST_EMAILS: '1' },
  });
  const { ticket_ids } = await post(server, '/api/test/emails/seed');
  const sent = async () =>
    (await getJson(server, '/api/test/emails/count')).emails.map(({ input }: any) => input.subject);
  // The seed starts with three jobs. The sixth single email after them gets no answer.
  const [first] = ticket_ids as string[];
  const unanswered = ticket_ids[8];

  const context = await newContext({ viewport: { width: 1280, height: 900 } });
  const page = await openReviewPass(context, server, CARD);
  const card = page.locator(CARD);
  await expect(card).toContainText('lena@brightworksigns.example', { timeout: WAIT_MS });
  await expect(card).toContainText('We want a brass sign for the door of our studio');
  await page.keyboard.press('ControlOrMeta+Enter');
  await card.locator('textarea').first().focus();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(card.locator('[data-draft="send"]')).toBeEnabled();
  expect(await sent()).toEqual([]);
  await expect(card.locator('[data-after-send]')).toContainText('the next step is “Answers from the shops”');

  await card.locator('[data-draft="send"]').dblclick();
  await expect(card).toContainText('Garden Room on 21 January', { timeout: WAIT_MS });
  expect(await sent()).toEqual(['A brass sign for our door']);
  expect((await getJson(server, `/api/tickets/${first}/workspace`)).stage).not.toBe('needs_shops');

  // The email goes out and no answer comes back.
  const phone = await (await newContext({ viewport: { width: 390, height: 844 } })).newPage();
  // Characters that a screen does not show stand on the card as their codes, and a long file name keeps its end.
  const long = `${'plan-of-the-new-garden-room-'.repeat(5)}\u202Efdp.exe`;
  await phone.route(/\/drafts\/[^/]+(\/earlier)?$/, async (route) => {
    if (route.request().method() !== 'GET') return await route.fallback();
    if (route.request().url().endsWith('/earlier'))
      return await route.fulfill({ json: { message: { from: 'Mo\u3164 <mo@shop.example>', at: null, text: 'Yes\u200B\nthanks' } } });
    const response = await route.fetch();
    const view = await response.json();
    Object.assign(view.content, {
      ...{ from: { name: null, address: 'a\u034F@b.example' }, to: [{ name: 'Jo\u3164', address: 'jo\u034F@shop.example' }] },
      ...{ subject: 'Hi \u202Ereh', body: 'One\u{E0041}\n\u{1F469}\u200D\u{1F4BB} two', is_reply: true },
      ...{ files: [{ index: 0, name: long, byte_count: 2_000 }], other: [{ name: 'x\u200B', value: 'y\u2066' }] },
    });
    await route.fulfill({ response, json: view });
  });
  await phone.goto(`${server.base}/#/ticket/${unanswered}`);
  const email = phone.locator('[data-email-draft]');
  await expect(email.locator('summary')).toContainText('Mo[U+3164]', { timeout: WAIT_MS });
  const shown = (await email.evaluate((node) => node.textContent))!;
  for (const words of [
    ...['from a[U+034F]@b.example', 'Jo[U+3164] jo[U+034F]@shop.example', 'Hi [U+202E]reh'],
    ...['One[U+E0041]\n\u{1F469}\u200D\u{1F4BB} two', long.replace('\u202E', '[U+202E]')],
    ...['x[U+200B] y[U+2066]', 'Yes[U+200B]\nthanks'],
  ])
    expect(shown).toContain(words);
  expect(await email.locator('.file b').evaluate((name) => name.scrollWidth <= name.clientWidth)).toBe(true);
  // A read that is still on its way must not outlive the test.
  await phone.unrouteAll({ behavior: 'wait' });
  await phone.locator('[data-draft="send"]').click({ timeout: WAIT_MS });
  const status = phone.locator('[data-draft-state="unknown"]');
  await expect(status).toContainText('Nobody knows if this went out.', { timeout: WAIT_MS });
  const edge = (await phone.locator('[data-approval-block], .step-content').first().boundingBox())!;
  for (const choice of ['[data-send-back]', '[data-draft="not_sent"]', '[data-draft="went_out"]'])
    expect((await phone.locator(choice).boundingBox())!.x).toBeGreaterThanOrEqual(edge.x);
  await phone.locator('[data-draft="went_out"]').click();
  await expect
    .poll(async () => (await getJson(server, `/api/tickets/${unanswered}/workspace`)).stage, { timeout: WAIT_MS })
    .toBe('done');
  expect(await sent()).toHaveLength(2);
});
