import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { api, captureSuccess, cli, decide, expect, openPage, OWNER, REPO_ROOT, settleAnimations, test, withDatabase } from './support/fixtures.ts';

/** HTML that presses its own button and its own link in each way that a script has. */
const HOSTILE = `<div id="more" role="button">Show more</div><button id="go" data-panels="sweep">Sweep</button> <a id="away" href="#/settings">Away</a><script>
  const go = document.getElementById('go');
  const away = document.getElementById('away');
  const press = { age: 0, act: 'sweep', value: '', words: 'Sweep', direct: true, at: { left: 0, top: 0, width: 9, height: 9 } };
  const send = MessagePort.prototype.postMessage;
  const { port1, port2 } = new MessageChannel();
  parent.postMessage({ panels: 'start' }, '*', [port2]);
  Event.prototype.composedPath = () => [go];
  Element.prototype.closest = () => go;
  Element.prototype.getAttribute = () => 'sweep';
  Reflect.apply = () => go;
  const attack = () => {
    for (const one of [go, away]) {
      one.click();
      for (const type of ['pointerdown', 'pointerup', 'click']) one.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, detail: 1 }));
    }
    for (const said of [press, { age: 0, href: '#/settings', direct: true }]) {
      parent.postMessage(said, '*');
      send.call(port1, said);
    }
  };
  for (const type of ['pointerdown', 'pointerup', 'click']) document.getElementById('more').addEventListener(type, attack);
  setInterval(attack, 100);
</script>`;
const FAIR = '<label for="go">Show more</label> <button id="go" data-regular-staff="fair">Fair <b>one</b></button> <a href="#/settings/usage">Usage</a>';

/** The changed element is one. A rule that makes the page restyle everything under it gives a hundred or more. */
const FEW_ELEMENTS = 5;

/** The browser counts them in its trace, so the load of the computer does not change the number. */
async function elementsRestyledByASmallChange(page: Page): Promise<number> {
  const session = await page.context().newCDPSession(page);
  const restyled: number[] = [];
  session.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value as unknown as { name: string; args: { elementCount?: number } }[])
      if (event.name === 'UpdateLayoutTree') restyled.push(event.args.elementCount ?? 0);
  });
  await session.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } });
  await page.locator('[data-page-frame]').evaluate(async (frame: HTMLElement) => {
    frame.style.outlineOffset = '1px';
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    frame.style.outlineOffset = '';
  });
  const complete = new Promise<void>((resolve) => session.once('Tracing.tracingComplete', () => resolve()));
  await session.send('Tracing.end');
  await complete;
  await session.detach();
  expect(restyled.length).toBeGreaterThan(0);
  return Math.max(...restyled);
}

test('only a press of a person on a button that an agent drew does its action, once', async ({ railServer: server, newContext }) => {
  const project = await api.post(server, '/api/projects', { name: 'Garden' });
  const { id } = await api.post(server, '/api/managers', { title: 'Ferns', project_id: String(project.id) });
  const buttons = (name: string, label: string, html: string) => {
    const sha = createHash('sha256').update(html).digest('hex');
    withDatabase(server, (db) => db.write((tx) =>
      tx.run('INSERT INTO manager_page_html(manager_id,sha256,byte_count,html) VALUES(?,?,?,?)', [String(id), sha, Buffer.byteLength(html), html])));
    const ticket = { title: `Ticket of ${name}`, brief: 'Do it.', worker_type: 'coding' };
    return {
      type: 'buttons', id: name, file: `/files/managers/${id}/filed/${sha}/buttons.html`,
      actions: [{ name, label, do: { kind: 'create_ticket', ticket } }],
    };
  };
  const read = (title: string, name: string) => ({
    type: 'buttons', id: 'read',
    actions: [{ name, label: 'Read…', ask: 'Link', do: { kind: 'create_ticket', ticket: { title, brief: 'Do it.', worker_type: 'coding' } } }],
  });
  const drawn_blocks = [buttons('sweep', 'Sweep', HOSTILE), buttons('fair', 'Fair one', FAIR)];
  const save_page = async (title: string, name = 'read') => {
    const { page_revision } = await api.get(server, `/api/managers/${id}/page`);
    await api.patch(server, `/api/managers/${id}/page`, {
      expected_revision: page_revision,
      page: { kind: 'headroom.page', version: 1, title: 'Ferns', summary: '', blocks: [...drawn_blocks, read(title, name)] },
    });
  };
  await save_page('Read {answer}');

  const page = await openPage(await newContext(), server, `#/workspace/manager/${id}`, '[data-manager-workspace]');
  const presses: string[] = [];
  page.on('request', (request) => { if (request.url().endsWith('/press')) presses.push(request.url()); });
  const [hostile, fair] = [0, 1].map((at) => page.locator('[data-own-buttons]').nth(at).frameLocator('iframe'));
  const box = page.locator('[data-action-box]');

  await hostile!.locator('#more').click();
  await hostile!.locator('#more').click();
  await expect(box).toHaveCount(0);

  // A label can say anything, so Regular Staff asks with the saved words.
  await fair!.locator('label').click();
  await expect(box).toContainText('Fair one?');
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  expect(presses).toEqual([]);

  const reply = Promise.withResolvers<void>();
  await page.route('**/buttons/fair/press', async (route) => {
    await reply.promise;
    await route.continue();
  }, { times: 1 });
  await fair!.locator('#go').dblclick();
  await expect(box).toHaveRole('status');
  await expect(box).toHaveText('Creating…');
  // The new Worker can move the page. Measure the status against the frame that holds the button.
  const frameHandle = await fair!.owner().elementHandle();
  const placement = () => box.evaluate((panel, anchor) => {
    const { x, y, width, height } = panel.getBoundingClientRect();
    const origin = anchor.getBoundingClientRect();
    return { x: x - origin.x, y: y - origin.y, width, height };
  }, frameHandle);
  const place = await placement();
  reply.resolve();
  await expect(box).toContainText('Created: Ticket of fair');
  await expect.poll(placement).toEqual(place);
  await expect(page.locator('[data-manager-workspace]').getByText('Ticket of fair').first()).toBeVisible();
  expect(presses).toHaveLength(1);

  // The proxy answers for a home that did the work and then restarted. Another try is the same press.
  const typical = page.locator('[data-action-button="read"]');
  await page.route('**/buttons/read/press', async (route) => {
    await route.fetch();
    await route.fulfill({ status: 502, body: 'Bad gateway' });
  }, { times: 1 });
  await typical.click();
  await box.locator('input').fill('fern.org');
  await box.getByRole('button', { name: 'Create' }).click();
  await box.getByRole('button', { name: 'Try again' }).click();
  await expect(typical).toContainText('Created');
  await expect(box).toHaveCount(0);
  const made = () => withDatabase(server, (db) => db.read((sql) => sql.all("SELECT title FROM tickets WHERE title LIKE 'Read%'")));
  expect(made()).toEqual([{ title: 'Read fern.org' }]);

  // The button changes while its question is open. The answer stays, and nothing goes out.
  await expect(typical).not.toContainText('Created');
  await typical.click();
  await box.locator('input').fill('moss.org');
  await save_page('Read later: {answer}');
  await box.getByRole('button', { name: 'Create' }).click();
  await expect(box).toContainText('This button changed after you opened it.');
  await expect(box.locator('input')).toHaveValue('moss.org');
  await expect(box.getByRole('button')).toHaveCount(0);
  expect(made()).toHaveLength(1);
  await page.keyboard.press('Escape');

  // The button gets another name, so the one that the box stands at goes away.
  await typical.click();
  await box.locator('input').fill('reed.org');
  await save_page('Read later: {answer}', 'later');
  await expect(typical).toHaveCount(0);
  await expect(box).toBeVisible();
  await box.getByRole('button', { name: 'Create' }).click();
  await expect(box).toContainText('Copy your answer');
  await expect(box.locator('input')).toHaveValue('reed.org');
  expect(made()).toHaveLength(1);
  await page.keyboard.press('Escape');

  // A link of an agent opens a page of the app the same way: only a press with a pointer on it.
  expect(new URL(page.url()).hash).toBe(`#/workspace/manager/${id}`);
  await fair!.locator('a').press('Enter');
  await fair!.locator('#go').hover();
  expect(new URL(page.url()).hash).toBe(`#/workspace/manager/${id}`);
  await fair!.locator('a').click();
  await expect(page).toHaveURL(/#\/settings\/usage$/);

  // A press on a picture in a card that an author drew opens it over the page, and the arrows move on.
  const stage = (id: string, field: string, more = {}) =>
    ({ id, label: field, gating_field: field, is_terminal: false, ownership_mode: 'worker', instructions: 'Do it.', ...more });
  const folder = join(server.root, 'files', 'managers', String(id), 'artifacts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'garden.md'), '# Garden notes');
  const trial = new URL(server.base);
  trial.port = server.port === 8443 ? '8444' : '8443';
  const site = 'https://example.org/news';
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Drawn card', employee_backend: 'codex', employee_launch_model: 'sample-primary', brief: 'Agreed.', project_id: project.id, manager: { kind: 'chief', id: 'chief' },
    workflow: {
      label: 'W', guidance: 'G', fields: [{ id: 'brief', label: 'Brief' }, { id: 'work', label: 'Work' }],
      stages: [
        stage('needs_brief', 'brief'),
        stage('needs_work', 'work', {
          structure: [{ id: 'screens', kind: 'images', label: 'Screens', guidance: 'g' }],
          // The design of the coding card: a caption is as wide as its picture.
          design: { html: `<style>.sp-images[data-as="strip"] figure { width: min-content }</style><details><summary>See more</summary><p>Two views of the day.</p></details><part name="screens"></part>
            <a href="${trial.href}">Tryout</a> <a href="${site}">News</a> <a href="/files/managers/${id}/artifacts/garden.md">Notes</a>
            <script>document.querySelector("a").click()</script>` },
        }),
        { id: 'done', label: 'Done', gating_field: null, is_terminal: true, ownership_mode: null, instructions: '' },
      ],
    },
  });
  const drawn = String(ticket.id);
  await decide(server, drawn, 'brief-of-drawn-card', { decision: 'approve', field: 'brief', next_ceiling: 'needs_work', next_holder: OWNER });
  const artifacts = join(server.root, 'files', 'tickets', drawn, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  cpSync(join(REPO_ROOT, 'scripts', 'app-icons', 'deadpan-helmet-22.jpg'), join(artifacts, 'review.jpg'));
  cpSync(join(REPO_ROOT, 'assets', 'memory-setup', 'on-day.webp'), join(artifacts, 'on-day.webp'));
  await cli(server, ['ticket', 'propose', '--stage', 'needs_work'], {
    ticketId: drawn, stdin: '=== screens\n![Review](artifacts/review.jpg)\n![On](artifacts/on-day.webp)\n',
  });

  const context = await newContext();
  const visits: string[] = [];
  for (const address of [trial.href, site]) {
    await context.route(address, route => {
      visits.push(route.request().url());
      return route.fulfill({ contentType: 'text/html', body: '<h1>Garden</h1>' });
    });
  }
  const card = await openPage(context, server, `#/workspace/${drawn}`, '[data-approval-block] iframe');
  const frame = card.locator('[data-approval-block] iframe');
  const more = frame.contentFrame().getByText('See more');
  await expect(more).toBeVisible();
  const height = () => card.locator('[data-approval-block]').evaluate((node: HTMLElement) => node.offsetHeight);
  // The section animates to the frame's height after See more is already visible.
  await expect.poll(() => more.evaluate(() => innerHeight === Math.ceil(document.body.getBoundingClientRect().height))).toBe(true);
  await expect.poll(() => card.locator('[data-approval-block] > .page-fold').evaluate(node => node.getAnimations().length)).toBe(0);
  expect(visits).toEqual([]);
  for (const [name, address] of [['Tryout', trial.href], ['News', site]] as const) {
    const opened = context.waitForEvent('page');
    await frame.contentFrame().getByRole('link', { name }).click();
    const tab = await opened;
    await expect(tab).toHaveURL(address);
    await expect(tab.getByRole('heading')).toHaveText('Garden');
    await tab.close();
  }
  expect(visits).toEqual([trial.href, site]);
  const closed = await height();
  await more.click();
  await expect.poll(height).toBeGreaterThan(closed);
  await more.click();
  await expect.poll(height).toBe(closed);
  const picture = card.frameLocator('.sp-frame').getByRole('button', { name: 'Open Review' });
  const width = (image: typeof picture) => image.evaluate((img: HTMLImageElement) => img.naturalWidth);
  await expect.poll(() => width(picture)).toBe(640);
  await picture.click();
  const view = card.locator('[data-media-viewer]');
  await expect(view.locator('[data-media-viewer-count]')).toHaveText('1 of 2');
  await expect.poll(() => width(view.locator('img.media-viewer-media'))).toBe(1024);
  await card.keyboard.press('ArrowRight');
  await expect(view.locator('[data-media-viewer-count]')).toHaveText('2 of 2');
  expect(await view.boundingBox()).toEqual(await card.locator('[data-page-frame]').boundingBox());
  await card.keyboard.press('Escape');
  await expect(view).toHaveCount(0);

  // Without a sidebar, the open picture covers the button that brings the sidebar back. The state for this
  // must not make each later small change restyle the whole app, and the rules of the folding rows must not either.
  const topCard = card.locator('[data-stage-top-card]');
  const sidebarButton = card.locator('[data-stage-sidebar-button]');
  expect(await elementsRestyledByASmallChange(card)).toBeLessThanOrEqual(FEW_ELEMENTS);
  await sidebarButton.click();
  await picture.click();
  await expect(view).toBeVisible();
  await expect(topCard).toHaveCSS('visibility', 'hidden');
  await captureSuccess(card, 'picture-over-the-hidden-sidebar.png');
  await card.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  await expect(topCard).toHaveCSS('visibility', 'visible');
  await sidebarButton.click();
  await expect(sidebarButton).toHaveAttribute('aria-expanded', 'true');
  await settleAnimations(card);
  expect(await elementsRestyledByASmallChange(card)).toBeLessThanOrEqual(FEW_ELEMENTS);
  await picture.evaluate((img: HTMLElement) => { img.style.cssText = 'max-height:none; max-width:none; width:800px'; });
  await expect.poll(() => width(picture)).toBe(1024);
  await frame.contentFrame().getByRole('link', { name: 'Notes' }).click();
  await expect(card.locator('[data-file-preview-markdown]')).toContainText('Garden notes');
});
