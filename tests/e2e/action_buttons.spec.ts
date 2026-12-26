import { createHash } from 'node:crypto';
import { api, expect, openPage, test, withDatabase } from './support/fixtures.ts';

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
      tx.run('INSERT INTO manager_page_html(manager_id,sha256,byte_count,html) VALUES(?,?,?,?)', [String(id), sha, Buffer.byteLength(html), html])));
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
