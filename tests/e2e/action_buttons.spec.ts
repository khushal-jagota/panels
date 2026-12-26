import { createHash } from 'node:crypto';
import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { api, cli, decide, expect, openPage, OWNER, REPO_ROOT, test, withDatabase } from './support/fixtures.ts';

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
const FAIR = '<label for="go">Show more</label> <button id="go" data-panels="fair">Fair <b>one</b></button> <a href="#/settings/usage">Usage</a>';

test('only a press of a person on a button that an agent drew does its action, once', async ({ railServer: server, newContext }) => {
  const project = await api.post(server, '/api/projects', { name: 'Garden' });
  const { id } = await api.post(server, '/api/managers', { title: 'Ferns', project_id: String(project.id) });
  const buttons = (name: string, label: string, html: string) => {
    const sha = createHash('sha256').update(html).digest('hex');
    withDatabase(server, (db) => db.write((tx) =>
      tx.run('INSERT INTO manager_page_html VALUES(?,?,?,?)', [String(id), sha, Buffer.byteLength(html), html])));
    const ticket = { title: `Ticket of ${name}`, brief: 'Do it.', worker_type: 'coding' };
    return {
      type: 'buttons', id: name, file: `/files/managers/${id}/filed/${sha}/buttons.html`,
      actions: [{ name, label, do: { kind: 'create_ticket', ticket } }],
    };
  };
  const { page_revision } = await api.get(server, `/api/managers/${id}/page`);
  await api.patch(server, `/api/managers/${id}/page`, {
    expected_revision: page_revision,
    page: { kind: 'headroom.page', version: 1, title: 'Ferns', summary: '', blocks: [buttons('sweep', 'Sweep', HOSTILE), buttons('fair', 'Fair one', FAIR)] },
  });

  const page = await openPage(await newContext(), server, `#/workspace/manager/${id}`, '[data-manager-workspace]');
  const presses: string[] = [];
  page.on('request', (request) => { if (request.url().endsWith('/press')) presses.push(request.url()); });
  const [hostile, fair] = [0, 1].map((at) => page.locator('[data-own-buttons]').nth(at).frameLocator('iframe'));
  const box = page.locator('[data-action-box]');

  await hostile!.locator('#more').click();
  await hostile!.locator('#more').click();
  await expect(box).toHaveCount(0);

  // A label can say anything, so Panels asks with the saved words.
  await fair!.locator('label').click();
  await expect(box).toContainText('Fair one?');
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  expect(presses).toEqual([]);

  await fair!.locator('#go').dblclick();
  await expect(box).toContainText('Created: Ticket of fair');
  await expect(page.locator('[data-manager-workspace]').getByText('Ticket of fair').first()).toBeVisible();
  expect(presses).toHaveLength(1);

  // A link of an agent opens a page of the app the same way: only a press with a pointer on it.
  expect(new URL(page.url()).hash).toBe(`#/workspace/manager/${id}`);
  await fair!.locator('a').press('Enter');
  await fair!.locator('#go').hover();
  expect(new URL(page.url()).hash).toBe(`#/workspace/manager/${id}`);
  await fair!.locator('a').click();
  await expect(page).toHaveURL(/#\/settings\/usage$/);
});

test('a press on a picture in a card that an author drew opens it over the page, and the arrows move on', async ({ railServer: server, newContext }) => {
  const project = await api.post(server, '/api/projects', { name: 'Pictures' });
  const stage = (id: string, field: string, more = {}) =>
    ({ id, label: field, gating_field: field, is_terminal: false, ownership_mode: 'worker', instructions: 'Do it.', ...more });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Drawn card', employee_backend: 'codex', employee_launch_model: 'sample-primary', brief: 'Agreed.', project_id: project.id, manager: { kind: 'chief', id: 'chief' },
    workflow: {
      label: 'W', guidance: 'G', fields: [{ id: 'brief', label: 'Brief' }, { id: 'work', label: 'Work' }],
      stages: [
        stage('needs_brief', 'brief'),
        stage('needs_work', 'work', {
          structure: [{ id: 'screens', kind: 'images', label: 'Screens', guidance: 'g' }],
          // The design of the coding card: a caption is as wide as its picture.
          design: { html: '<style>.sp-images[data-as="strip"] figure { width: min-content }</style><part name="screens"></part>' },
        }),
        { id: 'done', label: 'Done', gating_field: null, is_terminal: true, ownership_mode: null, instructions: '' },
      ],
    },
  });
  const id = String(ticket.id);
  await decide(server, id, 'brief-of-drawn-card', { decision: 'approve', field: 'brief', next_ceiling: 'needs_work', next_holder: OWNER });
  const artifacts = join(server.root, 'files', 'tickets', id, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  for (const name of ['off-day', 'on-day']) cpSync(join(REPO_ROOT, 'assets', 'memory-setup', `${name}.webp`), join(artifacts, `${name}.webp`));
  await cli(server, ['ticket', 'propose', '--stage', 'needs_work'], {
    ticketId: id, stdin: '=== screens\n![Off](artifacts/off-day.webp)\n![On](artifacts/on-day.webp)\n',
  });

  const page = await openPage(await newContext(), server, `#/workspace/${id}`, '[data-approval-block] iframe');
  await page.frameLocator('.sp-frame').getByRole('button', { name: 'Open Off' }).click();
  const view = page.locator('[data-media-viewer]');
  await expect(view.locator('[data-media-viewer-count]')).toHaveText('1 of 2');
  await page.keyboard.press('ArrowRight');
  await expect(view.locator('[data-media-viewer-count]')).toHaveText('2 of 2');
  expect(await view.boundingBox()).toEqual(await page.locator('[data-page-frame]').boundingBox());
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
});
