/** The User connects Slack in Settings and talks with The Boss there. A stand-in plays Slack. */
import { start_slack_stand_in, STAND_IN_TOKENS } from '../../server/boss_chat/slack/testing/slack_stand_in.ts';
import { bindConversation, captureSuccess, connectedMessage, expect, openPage, restartServer, stopServer, test, WAIT_MS } from './support/fixtures.ts';
import { getJson, post } from './support/conversation.ts';

const BOSS = { kind: 'chief', id: 'chief' };

test('the User connects Slack in Settings, and The Boss answers there, also after a restart', async ({ serverFactory, newContext }) => {
  const slack = await start_slack_stand_in();
  try {
    // Slack stamps real times, so the home needs the real clock too.
    const server = await serverFactory({ host: 'test_host', fakeNow: '', environment: { REGULAR_STAFF_TEST_SLACK_ADDRESS: slack.address } });
    await post(server, '/api/test/signals/boss/start');
    await post(server, '/api/test/signals/boss/finish');
    await bindConversation(server, 'agent', 'manager_chief', 'boss');
    const delivered = async () => ((await getJson(server, '/api/test/signals/boss/delivered')).texts as string[]).join('\n');
    const eyes = (text: string) => slack.chat.find((message) => message.text === text)?.reactions;

    const page = await openPage(await newContext(), server, '#/settings/connections', '[data-connection-row="boss-in-slack"]');
    const row = page.locator('[data-connection-row="boss-in-slack"]');
    await row.getByRole('button', { name: /The Boss in Slack/ }).click();
    await row.getByLabel('Bot token').fill('xoxp-invented');
    await row.getByLabel('App-level token').fill(STAND_IN_TOKENS.app_token);
    await row.getByRole('button', { name: 'Continue' }).click();
    await expect(row.getByRole('alert')).toHaveText('This is not a bot token. It must start with xoxb-.');
    await row.getByLabel('Bot token').fill(STAND_IN_TOKENS.bot_token);
    await row.getByRole('button', { name: 'Continue' }).click();
    const code = await row.getByLabel('Code').innerText();
    await expect.poll(() => slack.lines, { timeout: WAIT_MS }).toBe(1);
    slack.write(code.toLowerCase());
    await expect(row).toContainText('Connected to Example Team', { timeout: WAIT_MS });

    slack.write('What waits for me today?');
    await expect.poll(delivered, { timeout: WAIT_MS }).toContain('What waits for me today?');
    await connectedMessage(server, 'boss', BOSS, 'The price page is ready.');
    await post(server, '/api/test/signals/boss/finish');
    await expect.poll(() => slack.posted(), { timeout: WAIT_MS }).toEqual(['Connected. Write to me here.', 'The price page is ready.']);
    await expect.poll(() => eyes('What waits for me today?'), { timeout: WAIT_MS }).toEqual(['eyes']);

    await page.goto(`${server.base}/#/workspace/chief-of-staff`);
    await page.getByRole('button', { name: 'Open the conversation full height' }).click();
    const message = page.locator('.chat-u', { hasText: 'What waits for me today?' });
    await expect(message).toContainText('from Slack', { timeout: WAIT_MS });
    await captureSuccess(page, 'boss-in-slack-chat.png');

    await stopServer(server);
    slack.write('And tomorrow?');
    await restartServer(server);
    await expect.poll(() => eyes('And tomorrow?'), { timeout: WAIT_MS }).toEqual(['eyes']);
    await expect.poll(delivered, { timeout: WAIT_MS }).toContain('And tomorrow?');
    await connectedMessage(server, 'boss', BOSS, 'Nothing yet.');
    await expect.poll(() => slack.posted(), { timeout: WAIT_MS }).toEqual(['Connected. Write to me here.', 'The price page is ready.', 'Nothing yet.']);
  } finally {
    await slack.close();
  }
});
