import type { MemoryView } from '../../server/memory/contracts.ts';
import { problem_words } from '../../server/memory/problem_words.ts';
import { parse_backend_instance_id } from '../../server/drivers/core/identity.ts';
import { WAIT_MS, api, expect, test } from './support/fixtures.ts';

const backend_key = parse_backend_instance_id('claude');
const EMPTY: MemoryView = {
  available: true, choices: null, search_service: null, search_key_refused: false, activity: 'off',
  programs_download: { total_bytes: 115_973_652, downloaded_bytes: null },
  night_runs: false, next_night: null, last_night: null, problem: null, macs: [], mac_sources: null,
  agents: [{
    backend_key, label: 'Claude', signed_out: false, newest_small_model: 'small', newest_middle_model: 'middle',
    models: [{ model_id: 'small', display_name: 'Small' }, { model_id: 'middle', display_name: 'Middle' }],
  }],
};

// The programs of the memory are only in a package, so this server gives its answers from here.
test('the setup goes on after a refused key, a reload and a failed start, up to Review', async ({ serverFactory, newContext }) => {
  const server = await serverFactory({
    host: 'test_host', databaseName: 'conversation-signals-proof.db', environment: { PLAN_SHOW_SELF_IMPROVING_STAFF: '1' },
  });
  const page = await (await newContext()).newPage();
  page.setDefaultTimeout(WAIT_MS);
  let view = EMPTY;
  const turned_on: boolean[] = [];
  let sent: string[] = [];
  await page.route(/\/api\/memory$/, async (route) => {
    if (route.request().method() === 'PUT') {
      const { search_key, ...choices } = route.request().postDataJSON();
      if (search_key?.key === 'wrong')
        return route.fulfill({ status: 400, json: { error: { code: 'search_key_refused', message: 'OpenAI did not accept this key.' } } });
      turned_on.push(choices.enabled);
      sent = Object.keys(choices).sort();
      view = { ...view, choices: { ...view.choices, ...choices }, problem: null, search_service: search_key?.service ?? view.search_service };
    }
    return route.fulfill({ json: view });
  });
  /** The server changes by itself, and each change of the server makes the page read again. */
  const server_changes = async (change: Partial<MemoryView>) => {
    view = { ...view, ...change };
    await api.post(server, '/api/managers', { title: 'Invented' });
  };
  let current = page.locator('body');
  const step = async (name: string) => {
    current = page.locator(`[data-step="${name}"]:not([aria-hidden])`);
    await expect(current).toBeVisible();
  };
  // The step that leaves still has its own button for a moment.
  const press = (name: string) => current.getByRole('button', { name, exact: true }).click();

  await page.goto(`${server.base}/#/settings/self-improving`);
  await page.getByRole('link', { name: 'Set up', exact: true }).click();
  await step('memory');
  await press('Set up');
  await step('learn');
  await press('Continue');
  await step('models');
  await press('Continue');
  await step('accounts');
  await press('Skip');
  await step('search');
  await page.getByText('OpenAI', { exact: true }).click();
  await page.getByLabel('Paste the key here').fill('wrong');
  await press('Continue');
  await expect(page.getByText('OpenAI did not accept this key.')).toBeVisible();
  await page.reload();
  await step('search');
  await page.getByText('OpenAI', { exact: true }).click();
  await page.getByLabel('Paste the key here').fill('good');
  await press('Continue');
  await step('on');
  await expect(page.getByText('By meaning, with OpenAI')).toBeVisible();
  await expect(page.getByText('This downloads 116 MB.')).toBeVisible();
  expect(turned_on).not.toContain(true);

  await press('Turn on');
  await expect(page.getByRole('button', { name: 'Turning on' })).toBeDisabled();
  await server_changes({ programs_download: { total_bytes: 115_973_652, downloaded_bytes: 46_400_000 } });
  await expect(page.getByRole('button', { name: 'Downloading, 40%' })).toBeDisabled();
  await server_changes({ programs_download: null });
  // An older page must not bring its other choices back.
  expect(sent).toEqual(['enabled', 'setup_step', 'time_zone']);
  const problem = { kind: 'did_not_answer', agent_label: 'Claude' } as const;
  await server_changes({ choices: { ...view.choices!, enabled: false }, problem: { ...problem, ...problem_words(problem, view.choices!) } });
  await expect(page.getByText('Claude did not answer on the home machine. Nothing was read.')).toBeVisible();
  await step('failed');
  await press('Try again');
  await expect(page.getByRole('button', { name: 'Turning on' })).toBeDisabled();
  await server_changes({ activity: 'on', choices: { ...view.choices!, setup_step: null } });
  await step('learning');
  await page.getByRole('link', { name: 'Go to Review' }).click();
  await expect(page).toHaveURL(/#\/review/);
});
