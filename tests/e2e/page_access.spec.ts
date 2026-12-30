import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { openConversationLayer } from './support/conversation.ts';
import { keepHttpRequests } from './support/live_socket.ts';
import { api, connectedMessage, expect, managerPrincipal, openPage, test, withDatabase } from './support/fixtures.ts';

// Risk: a page can do more than the agent that wrote it, or it stops working for no reason. Gap: only
// a real browser shows what a page can load and send, and how large it is.
const LEFT_OUT = 'Some parts are left out, because the agent that wrote this page asks first.';
const NOT_RUN = 'Open this page in the Mac app or in a new version of Chrome to run it.';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Until its height is known, a page is there but hidden, and it moves when it shows. */
const pageShows = (place: Locator) => expect(place.locator('[data-html-loading]')).toHaveCount(0);

test('a page has the access of the agent that wrote it', async ({ railServer: server, newContext }) => {
  const heard: string[] = [];
  const outside = createServer((request, response) => {
    heard.push(request.url!);
    response.setHeader('access-control-allow-origin', '*').end('ok');
  });
  await new Promise<void>((resolve) => outside.listen(0, '127.0.0.1', resolve));
  const other = `http://localhost:${(outside.address() as AddressInfo).port}`;

  /** Asks the home and another site for everything, in each way that a page has. */
  const asks = `<img src="${other}/picture"><link rel="stylesheet" href="${other}/style"><video src="${other}/film"></video>
    <iframe src="${other}/frame"></iframe>
    <script>
      const send = (url, method, body) => fetch(url, { method, headers: { 'content-type': 'application/json' }, body }).catch(() => {});
      send('${server.base}/api/agent-access', 'PUT', '{"programs":{"claude":"bypassPermissions","codex":"full_access"}}');
      send('${server.base}/api/connections/cards/card/answer', 'POST', '{"answer":"allow_command"}');
      send('${other}/send', 'POST', 'words');
      navigator.sendBeacon('${other}/beacon', 'words');
      try { new WebSocket('${other.replace('http', 'ws')}/socket'); } catch {}
      try { open('${other}/window'); } catch {}
      try { top.location.href = '${other}/top'; } catch {}
    </script>`;
  /** Goes to another address by itself. */
  const goes = `<meta http-equiv="refresh" content="1;url=${other}/refresh"><form id="form" method="post" action="${server.base}/api/agent-access"></form>
    <script>document.getElementById('form').submit(); setTimeout(() => { location.href = '${other}/move'; }, 500);</script>`;
  const own = `<!doctype html><title>Ferns</title><link rel="stylesheet" href="look.css"><h1 id="title">Ferns</h1><img id="own" src="fern.png">
    <p id="ran">Not run</p><script src="own.js"></script><a id="next" href="next.html">Next</a> <a id="site" href="${other}/link?all=words">Site</a>
    <a id="tab" href="#second">Second</a> <a id="kept" href="${other}/kept" onclick="return false">Kept</a> <a id="late" href="#">Late</a><p id="second">Second</p>
    <style>#second:target { color: rgb(4, 5, 6); }</style><div id="open"></div><div id="shut"></div>
    <script>
      for (const mode of ['open', 'closed']) document.getElementById(mode === 'open' ? 'open' : 'shut').attachShadow({ mode })
        .innerHTML = '<a href="${other}/shadow" style="display:block;width:200px;height:30px">Shadow</a>';
      // The page has its own values for a press.
      for (const [type, name, value] of [[MouseEvent, 'altKey', false], [MouseEvent, 'button', 0], [Event, 'type', 'none'], [Event, 'target', null], [Node, 'nodeType', 3]])
        Object.defineProperty(type.prototype, name, { configurable: true, get: () => value });
      Event.prototype.composedPath = () => [];
      Event.prototype.preventDefault = () => {};
      Element.prototype.matches = () => false;
      document.getElementById('late').addEventListener('click', () => { document.getElementById('late').href = '${other}/late'; });
    </script>`;
  const tryout = other.replace('localhost', '127.0.0.1') + '/tryout';
  const card = `<p id="ran">Not run</p><script>document.getElementById('ran').textContent = 'Run';</script>
    <label><input type="checkbox" name="fern" data-answers>Fern</label> <button id="go" data-panels="tell">Tell all</button> <a id="usage" href="#/settings/usage">Usage</a> <a id="site" href="${other}/link">Site</a> <a id="trial" href="${tryout}">Tryout</a>${asks}`;

  const project = await api.post(server, '/api/projects', { name: 'Garden' });
  const { id } = await api.post(server, '/api/managers', { title: 'Ferns', project_id: String(project.id) });
  const folder = join(server.root, 'files', 'managers', String(id), 'artifacts');
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries({
    'own.html': own, 'next.html': `<h1>Next</h1>${asks}${goes}`, 'look.css': 'h1 { color: rgb(1, 2, 3); }', 'fern.png': PIXEL,
    'own.js': "document.getElementById('ran').textContent = 'Run';",
    'drawing.svg': `<svg xmlns="http://www.w3.org/2000/svg"><script>fetch('${other}/drawing');fetch('/api/agent-access')</script><a href="${other}/svg"><text id="title" y="20">Ferns</text></a></svg>`,
    'paper.pdf': '%PDF-1.4\n%%EOF',
  })) writeFileSync(join(folder, name), content);
  const address = (name: string) => `/files/managers/${id}/artifacts/${name}`;
  const sha = createHash('sha256').update(card).digest('hex');
  withDatabase(server, (db) => db.write((tx) => {
    tx.run('INSERT INTO manager_page_html(manager_id,sha256,byte_count,html) VALUES(?,?,?,?)', [String(id), sha, Buffer.byteLength(card), card]);
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,identity_environment_variables,access,created_at) VALUES('ferns','claude','/ferns',?,'full',1)`,
      [JSON.stringify([['PLAN_ACTOR', 'manager'], ['PLAN_MANAGER_ID', String(id)]])]);
    tx.run(`INSERT INTO agents(agent_key,conversation_id) VALUES(?,'ferns') ON CONFLICT(agent_key) DO UPDATE SET conversation_id='ferns'`, [`manager_${id}`]);
  }));
  const { page_revision } = await api.get(server, `/api/managers/${id}/page`);
  await api.patch(server, `/api/managers/${id}/page`, {
    expected_revision: page_revision,
    page: {
      kind: 'headroom.page', version: 1, title: 'Ferns', summary: '',
      blocks: [
        { type: 'buttons', id: 'tell', file: `/files/managers/${id}/filed/${sha}/card.html`, actions: [{ name: 'tell', label: 'Tell all', do: { kind: 'send_message', text: 'Tell.\u200b' } }] },
        { type: 'text', id: 'files', text: `[Own page](${address('own.html')}) [Paper](${address('paper.pdf')})` },
      ],
    },
  });
  const choose = (claude: string) => api.put(server, '/api/agent-access', { programs: { claude, codex: 'full_access' } });
  const access = async () => JSON.stringify((await api.get(server, '/api/agent-access')).programs);

  // Ask first: the page shows and works, and nothing of it reaches the home or another site.
  await choose('acceptEdits');
  await connectedMessage(server, 'ferns', managerPrincipal(String(id)), `Which one?\n\n<div><h2>Pick</h2><p id="ran">Not run</p><form data-answers><button name="Fern" value="Large">Large</button></form>${asks.replace(/\n\s*/g, '')}<script>document.getElementById('ran').textContent = 'Run';</script></div>`);
  const before = await access();
  // Only a new Chromium runs the scripts of such a page. Another browser shows the page without them.
  for (const runs of [true, false]) {
    const context = await newContext(runs ? {} : { userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/19.0 Safari/605.1.15' });
    const answered: string[] = [];
    context.on('response', (response) => {
      const url = new URL(response.url());
      if (url.origin === other || /\/answer$/.test(url.pathname) || (url.pathname === '/api/agent-access' && response.request().method() !== 'GET')) answered.push(url.href);
    });
    const lone = await context.newPage();
    for (const name of ['own.html', 'next.html']) {
      await lone.goto(server.base + address(name));
      const body = lone.frameLocator('iframe');
      await expect(body.locator('h1')).toContainText(name === 'next.html' ? 'Next' : 'Ferns');
      if (name === 'own.html') {
        await expect(body.locator('h1')).toHaveCSS('color', 'rgb(1, 2, 3)');
        expect(await body.locator('#own').evaluate((one: HTMLImageElement) => one.naturalWidth)).toBe(1);
        await expect(body.locator('#ran')).toHaveText(runs ? 'Run' : 'Not run');
        if (runs) await expect(lone.locator('[role=note]')).toBeHidden();
        else await expect(lone.locator('[role=note]')).toHaveText(NOT_RUN);
        await expect(lone).toHaveTitle('Ferns');
        // Each press stays in the page, with each button and key. A link in the page works.
        await body.locator('#tab').click();
        await expect(body.locator('#second')).toHaveCSS('color', 'rgb(4, 5, 6)');
        const presses: Parameters<Locator['click']>[0][] = [{ button: 'middle' }, { modifiers: ['Alt'] }, { modifiers: ['Control'] }, {}];
        for (const press of presses)
          for (const link of !runs ? ['#site'] : press?.button || press?.modifiers?.includes('Alt') ? ['#site', '#late', '#open', '#shut'] : ['#site', '#late', '#open'])
            await body.locator(link).click({ ...press, position: { x: 5, y: 5 } });
        await expect(body.locator('h1')).toBeVisible();
      }
      if (name === 'next.html') await expect(lone.locator('[role=note]')).toHaveText(runs ? LEFT_OUT : NOT_RUN);
      // A closed page makes no calls.
      if (runs) expect(await body.locator('body').evaluate(() => typeof RTCPeerConnection)).toBe('undefined');
      await lone.waitForTimeout(name === 'next.html' ? 1500 : 300);
      expect(lone.url()).toBe(server.base + address(name));
    }

    // Another file that can hold a link opens as text, or it is a download.
    await lone.goto(server.base + address('drawing.svg'));
    await expect(lone.locator('body')).toContainText('<svg');
    const paper = await context.request.get(server.base + address('paper.pdf'));
    expect(paper.headers()['content-disposition']).toMatch(/^attachment/);

    // The test browser has no viewer for a PDF.
    await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', { get: () => true }));
    const page = await openPage(context, server, `#/workspace/manager/${id}`, '[data-manager-workspace]');
    const block = page.locator('[data-own-buttons]').first();
    const inside = block.frameLocator('iframe').frameLocator('iframe');
    await expect(inside.locator('#ran')).toHaveText(runs ? 'Run' : 'Not run');
    await expect(block.frameLocator('iframe').locator('[role=note]')).toHaveText(runs ? LEFT_OUT : NOT_RUN);
    await pageShows(block);
    expect((await block.locator('iframe').boundingBox())!.height).toBeGreaterThan(40);

    // A press of a person asks before it does anything. An outside link shows its whole address.
    const box = page.locator('[data-action-box]');
    await inside.locator('#go').click();
    await expect(box).toContainText('Tell all?');
    // The box shows all that goes to the agent, with a code for each character that nobody sees.
    await expect(box.locator('dd')).toHaveText('Tell.[U+200B]\n\n(Button: Tell all)');
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    const link = page.locator('dialog[data-outside-link]');
    await context.route(tryout, route => route.fulfill({ contentType: 'text/html', body: '<h1>Tryout</h1>' }));
    await inside.locator('#trial').click();
    await expect(link).toContainText(tryout);
    const opened = context.waitForEvent('page');
    await link.getByRole('button', { name: 'Open' }).click();
    const tab = await opened;
    await expect(tab).toHaveURL(tryout);
    await tab.close();
    await expect(link).toBeHidden();
    await inside.locator('#usage').click();
    await expect(link).toContainText('#/settings/usage');
    await link.getByRole('button', { name: 'Cancel' }).click();
    await expect(link).toBeHidden();
    await inside.locator('#site').click();
    await expect(link).toContainText(`${other}/link`);
    await link.getByRole('button', { name: 'Cancel' }).click();
    await expect(link).toBeHidden();

    // The file beside the conversation opens the next file in the app.
    await page.getByRole('link', { name: 'Own page' }).click();
    const file = page.frameLocator('iframe[data-file-preview-html]').frameLocator('iframe');
    await expect(file.locator('h1')).toHaveText('Ferns');
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-artifact-viewer-fade'));
    await file.locator('#site').click();
    await expect(link).toContainText(`${other}/link?all=words`);
    await link.getByRole('button', { name: 'Cancel' }).click();
    await expect(link).toBeHidden();
    // A link that the page keeps for itself opens nothing. The second press of a double press does nothing.
    if (runs) await file.locator('#kept').click();
    await file.locator('#site').click();
    await link.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
    await expect(link).toContainText(`${other}/link?all=words`);
    await expect(link.getByRole('button', { name: 'Open' })).toBeDisabled();
    await expect(link.getByRole('button', { name: 'Open' })).toBeEnabled();
    await link.getByRole('button', { name: 'Cancel' }).click();
    await expect(link).toBeHidden();
    await file.locator('#next').click();
    await expect(link).toContainText(address('next.html'));
    await link.getByRole('button', { name: 'Open' }).click();
    await expect(page.frameLocator('iframe[data-file-preview-html]').last().frameLocator('iframe').locator('h1')).toHaveText('Next');
    await page.waitForTimeout(1500);
    const questions: string[] = [];
    page.on('request', (request) => { if (request.url().endsWith('/paper.pdf')) questions.push(request.method()); });
    await page.goto(`${server.base}/#/preview?source=manager&manager=${id}&path=artifacts%2Fpaper.pdf`);
    await expect(page.locator('.ticket-artifact-bar').getByRole('link', { name: 'Download paper.pdf' })).toBeVisible();
    // The app asks one time for each opening.
    await page.waitForTimeout(1000);
    expect(questions).toEqual(['HEAD']);

    // A page in a message is the same. Its answer shows before it goes to the agent.
    await page.goto(`${server.base}/#/workspace/manager/${id}`);
    await openConversationLayer(page);
    const chat = page.locator('[data-chat-page]');
    const question = chat.frameLocator('iframe').frameLocator('iframe');
    await expect(question.locator('#ran')).toHaveText(runs ? 'Run' : 'Not run');
    await pageShows(chat);
    if (runs) {
      await question.getByRole('button', { name: 'Large' }).click();
      await expect(question.getByRole('button', { name: 'Large' })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('[data-composer] [data-answers-tile]')).toContainText(/Fern\s*Large/);
      await expect(page.locator('[data-conversation-send]')).toBeEnabled();
    }

    expect(answered).toEqual([]);
    expect(heard).toEqual([]);
    expect(await access()).toBe(before);
    expect(context.pages()).toHaveLength(2);
  }

  // Full access: the same page is as before.
  await choose('bypassPermissions');
  const lone = await (await newContext()).newPage();
  await lone.goto(server.base + address('own.html'));
  await expect(lone.locator('#ran')).toHaveText('Run');
  expect(await lone.evaluate(async () => (await fetch('/api/agent-access')).status)).toBe(200);
  await lone.goto(server.base + address('next.html'));
  await expect.poll(() => heard).toContain('/picture');
  // Its answer goes with the press. A delivery that fails does not send the same press again.
  const context = await newContext();
  await keepHttpRequests(context);
  const page = await context.newPage();
  const sent: string[] = [];
  await page.route(/\/conversation\/send$/, (route) => {
    sent.push(route.request().postDataJSON().content[0].text);
    return route.fulfill({ json: { conversation_id: 'ferns', fate: 'refused', refusal_reason: 'write_to_backend_failed' } });
  });
  await page.goto(`${server.base}/#/workspace/manager/${id}`);
  await openConversationLayer(page);
  const chat = page.locator('[data-chat-page]');
  await expect(chat.frameLocator('iframe').locator('#ran')).toHaveText('Run');
  await pageShows(chat);
  await chat.frameLocator('iframe').getByRole('button', { name: 'Large' }).click();
  await expect(page.locator('[data-conversation-bubble] [data-answers-tile]')).toContainText(/Fern\s*Large/);
  await page.waitForTimeout(1000);
  expect(sent).toEqual(['Answers:\n- Fern: Large']);

  // Small HTML stands in the bubble with the words around it, and has nothing to open. The page above keeps its button.
  await connectedMessage(server, 'ferns', managerPrincipal(String(id)), 'Which pot?\n\n<form data-answers><p><button name="Pot" value="Clay">Clay</button> <button name="Pot" value="Steel">Steel</button></p></form>\n\nBoth fit.');
  const bubble = page.locator('[data-message-part="words"]').filter({ hasText: 'Which pot?' });
  await expect(bubble).toContainText('Both fit.');
  await expect(bubble.locator('[data-chat-page]').frameLocator('iframe').getByRole('button', { name: 'Clay' })).toBeVisible();
  await expect(bubble.getByRole('button', { name: /^Open/ })).toHaveCount(0);
  await expect(page.locator('[data-message-part="page"]').getByRole('button', { name: /^Open/ })).toHaveCount(1);
  outside.close();

  await test.step('a choice can clear an extra option and still toggle off', async () => {
    const form = await context.newPage();
    await form.setContent(`<form data-answers>
      <button name="Size">Small</button><button name="Size">Large</button>
      <button name="Extra" aria-pressed="true">Extra</button>
    </form>`);
    await form.addScriptTag({ path: join(import.meta.dirname, '../../assets/htmlAnswers.js') });
    const large = form.getByText('Large');
    const extra = form.getByText('Extra');
    await large.evaluate(button => button.addEventListener('click', () => {
      document.querySelector<HTMLButtonElement>('[name=Extra]')!.click();
    }, { once: true }));
    await large.click();
    await expect(extra).toHaveAttribute('aria-pressed', 'false');
    await expect(large).toHaveAttribute('aria-pressed', 'true');
    await large.click();
    await expect(large).toHaveAttribute('aria-pressed', 'false');
  });

  await test.step('the page can offer a valid reply only after a real press', async () => {
    for (const closed of [false, true]) {
      await choose(closed ? 'acceptEdits' : 'bypassPermissions');
      const question = closed ? 'Closed visit' : 'Open visit';
      await connectedMessage(server, 'ferns', managerPrincipal(String(id)), question + '\n\n' +
        '<form data-answers><div class="choices" style="display:grid;grid-template-columns:1fr 1fr">' +
        '<label><input type="radio" style="display:none"><span style="display:block">One</span></label>' +
        '<label><input type="radio" style="display:none"><span style="display:block">Two</span></label></div>' +
        '<input name="City" required>' +
        (closed ? '<button>Review answers</button>' : '<p><button class="main">Review answers</button></p>') + '</form>');
      const visit = await newContext();
      await keepHttpRequests(visit);
      const view = await visit.newPage();
      const requests: string[] = [];
      await view.route(/\/conversation\/send$/, route => {
        requests.push(route.request().postDataJSON().content[0].text);
        return route.fulfill({ json: { conversation_id: 'ferns', fate: 'refused', refusal_reason: 'write_to_backend_failed' } });
      });
      await view.goto(`${server.base}/#/workspace/manager/${id}`);
      await openConversationLayer(view);
      const message = view.locator('[data-message-part=words]').filter({ hasText: question });
      const outer = message.frameLocator('[data-chat-page] iframe');
      const inside = closed ? outer.frameLocator('iframe') : outer;
      const button = inside.getByRole('button', { name: 'Review answers' });
      const field = inside.locator('[name=City]');
      const tile = view.locator('[data-composer] [data-answers-tile]');
      await pageShows(message);
      await expect.poll(async () => (await message.locator('[data-chat-page]').boundingBox())?.width).toBeGreaterThanOrEqual(240);
      const row = inside.locator('.choices');
      const width = await row.evaluate(element => element.clientWidth);
      await expect.poll(() => row.locator('span').first().evaluate(element => element.clientWidth)).toBeCloseTo(width / 2, 0);
      const gap = () => field.evaluate(input =>
        input.closest('form')!.querySelector('button')!.getBoundingClientRect().top - input.getBoundingClientRect().bottom);
      expect(await gap()).toBeCloseTo(12, 0);
      await field.evaluate(input => input.setAttribute('style', 'width:100%'));
      expect(await gap()).toBeCloseTo(0, 0);
      await field.evaluate(input => input.setAttribute('style', ''));
      expect(await gap()).toBeCloseTo(12, 0);
      const choice = await field.evaluate(input => {
        const label = document.createElement('label');
        label.innerHTML = '<input type="radio"> <strong>Park</strong> · 12 seats<br><small>By the river</small>';
        input.after(label);
        const box = (selector: string) => label.querySelector(selector)!.getBoundingClientRect();
        const radio = box('input'), name = box('strong'), detail = box('small');
        const space = input.closest('form')!.querySelector('button')!.getBoundingClientRect().top - label.getBoundingClientRect().bottom;
        label.remove();
        return {
          aligned: radio.right < name.left && Math.abs(radio.top + radio.height / 2 - name.top - name.height / 2) < 2,
          column: name.left === detail.left && name.bottom <= detail.top,
          space,
        };
      });
      expect(choice).toEqual({ aligned: true, column: true, space: 12 });
      await button.click();
      await expect(tile).toHaveCount(0);
      await field.fill('Berlin');
      await button.evaluate((element: HTMLButtonElement) => {
        element.click();
        element.form!.requestSubmit(element);
        parent.postMessage({ panels: 'review', review: true }, '*');
      });
      await view.waitForTimeout(150);
      await expect(tile).toHaveCount(0);
      await button.click();
      await expect(tile).toContainText(/City\s*Berlin/);
      await expect(view.locator('[data-composer] [role=status]')).toHaveText(
        closed ? 'Check answers, then press ↑ to send.' : 'Press ↑ to send.',
      );
      if (closed) await expect(view.locator('[data-conversation-send]')).toBeDisabled();
      await expect(view.locator('[data-conversation-send]')).toBeEnabled();
      await field.fill('');
      await expect(tile).toHaveCount(0);
      await field.fill('Paris');
      await button.press('Enter');
      await expect(tile).toContainText(/City\s*Paris/);
      await view.getByRole('button', {name:'Remove answers'}).click();
      await expect(tile).toHaveCount(0);
      await button.click();
      await expect(tile).toContainText(/City\s*Paris/);
      expect(requests).toEqual([]);
      await view.locator('[data-conversation-send]').click();
      await expect.poll(() => requests).toEqual(['Answers:\n- City: Paris']);
      await view.close();
    }
  });

  await test.step('a small form from before saved copies offers its answers in the reply box', async () => {
    await choose('acceptEdits');
    await connectedMessage(server, 'ferns', managerPrincipal(String(id)), 'Where?\n\n<form data-answers><input name="City"></form>');
    withDatabase(server, db => db.write(tx => {
      tx.run("DELETE FROM conversation_message_pages WHERE conversation_id='ferns' AND sequence=(SELECT max(sequence) FROM conversation_message_pages WHERE conversation_id='ferns')");
    }));
    const old = await (await newContext()).newPage();
    await old.goto(`${server.base}/#/workspace/manager/${id}`);
    await openConversationLayer(old);
    const city = old.locator('[data-message-part=words]').filter({ hasText: 'Where?' }).locator('[data-chat-page][data-small]');
    await city.frameLocator('iframe').frameLocator('iframe').locator('[name=City]').fill('Berlin');
    await expect(old.locator('[data-composer] [data-answers-tile]')).toContainText(/City\s*Berlin/);
    await expect(old.locator('[data-conversation-send]')).toBeEnabled();
  });
});
