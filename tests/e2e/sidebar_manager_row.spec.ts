/**
 * Prove that sidebar rows are links whose right-click menu holds their page menu's actions,
 * Settle among them for a Manager, and that a touch long-press opens no row menu. Prove on a phone
 * that a finger opens the sidebar, and that Back closes the sidebar and an open conversation. Prove too
 * the Manager row's avatar: it appears only after the avatar read and takes no
 * room without one, and it is lit with its page open but not with one of its Tickets open. The
 * hover card carries a Manager's headline status on its title line, a Ticket's carries none,
 * and the status opens the Manager's page. Prove last that Delete sends the agreement of its
 * dialog. No cheaper test opens that dialog.
 *
 * Prove the black and white choice too: a Manager with the same drawing keeps its colour, a refused
 * save keeps the draft, and a reload and an older client keep the choice. Escape drops the draft,
 * Reset brings the colour back, and Done stays in reach in a short window. jsdom has no canvas.
 *
 * A row's link behaviour (a modifier click opens a new tab), its contextmenu event, and the
 * avatar's opacity, room and hover card are the browser's own, so jsdom tests cannot
 * see them. Set REGULAR_STAFF_UI_PROOF_DIR to save screenshots of the right-click menus and the new tab.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { api, expect, openPage, test, WAIT_MS, type ServerHandle } from './support/fixtures.ts';
import { mostRestyled } from './support/styles.ts';

const look = { avatar: { character: 'racer', eyes: 'round' }, colour: 'colour-6' };

/** Two Managers with one drawing: only the one with the choice turns black and white. */
async function proveBlackAndWhite(server: ServerHandle, newContext: () => Promise<BrowserContext>) {
  const project = await api.post(server, '/api/projects', { name: 'Garden proof' });
  const create = async (title: string) => {
    const { id } = await api.post(server, '/api/managers', { title, project_id: project.id });
    await api.patch(server, `/api/managers/${id}`, look);
    return id as string;
  };
  const calm = await create('Coastal wildflower distribution survey'), bright = await create('Bright');
  const saved = async (id = calm) => (await api.get(server, '/api/avatars')).managers
    .find((manager: { id: string }) => manager.id === id);

  const context = await newContext();
  const page = await openPage(context, server, `#/workspace/manager/${calm}`, '[data-manager-view]');
  page.setDefaultTimeout(WAIT_MS);
  // The most colourful opaque pixel that the canvas shows, 0 for grey. A canvas without one gives NaN,
  // which fails every comparison, so both checks wait for the drawing.
  const chroma = (selector: string) => page.locator(selector).evaluate((canvas: HTMLCanvasElement) => {
    const shown = document.createElement('canvas');
    shown.width = shown.height = canvas.width;
    const context = shown.getContext('2d')!;
    context.filter = getComputedStyle(canvas).filter;
    context.drawImage(canvas, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let most = -1;
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i + 3] === 255) most = Math.max(most, Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) - Math.min(pixels[i], pixels[i + 1], pixels[i + 2]));
    return most < 0 ? NaN : most;
  });
  const card = (id: string) => `.manager-card[data-manager="${id}"] .item-title canvas[data-felt]`;
  const head = '.avatar-trigger canvas[data-felt]';
  const inColour = async (selector: string) => expect.poll(() => chroma(selector)).toBeGreaterThan(40);
  const inGrey = async (selector: string) => expect.poll(() => chroma(selector)).toBeLessThan(3);
  const editor = page.locator('[data-avatar-editor]');
  const open = async () => {
    await page.locator('.avatar-trigger').click();
    await expect(editor).toBeVisible();
  };
  const choice = editor.getByRole('checkbox', { name: 'Black and white' });
  const done = editor.getByRole('button', { name: 'Done' });
  await inColour(card(calm));

  await open();
  await choice.focus();
  await page.keyboard.press('Space');
  for (const selector of [card(calm), head, '.avatar-editor-hero canvas[data-felt]']) await inGrey(selector);
  await inColour(card(bright));
  expect(await editor.locator('.avatar-editor-pick canvas').evaluateAll((tiles) => tiles.every((tile) => getComputedStyle(tile).filter === 'grayscale(1)'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await inColour(card(calm));

  await open();
  await choice.check();
  await page.route(`**/api/managers/${calm}`, (route) => route.abort());
  await done.click();
  await expect(editor.locator('.avatar-editor-error')).toBeVisible();
  await expect(choice).toBeChecked();
  await inGrey(card(calm));
  await page.unroute(`**/api/managers/${calm}`);
  await done.click();
  await expect(editor).toHaveCount(0);
  expect(await saved()).toMatchObject({ ...look, black_and_white: true });
  expect(await saved(bright)).toMatchObject({ ...look, black_and_white: false });

  await api.patch(server, `/api/managers/${calm}`, { avatar: { character: 'ghost', eyes: 'joy' }, colour: 'colour-2' });
  await page.setViewportSize({ width: 1280, height: 540 });
  await page.reload();
  await inGrey(card(calm));
  await inGrey(head);
  await inColour(card(bright));
  await open();
  await expect(choice).toBeChecked();
  await expect(done).toBeInViewport({ ratio: 1 });
  await editor.getByRole('button', { name: 'Reset avatar' }).click();
  await expect(choice).not.toBeChecked();
  await done.click();
  await expect(editor).toHaveCount(0);
  expect((await saved()).black_and_white).toBe(false);
  await inColour(card(calm));
}

const INPUTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, hasTouch: false },
  { name: 'touch', viewport: { width: 390, height: 820 }, hasTouch: true },
];

for (const { name, viewport, hasTouch } of INPUTS) {
  test(`sidebar_manager_row_${name}`, async ({ server, newContext }) => {
    const project = await api.post(server, '/api/projects', { name: 'Row proof' });
    const item = await api.post(server, '/api/managers', { title: 'Row links', project_id: project.id });
    await api.patch(server, `/api/managers/${item.id}/page`, { page: {
      kind: 'headroom.page', version: 1, title: '', summary: '',
      blocks: [{ type: 'checklist', id: 'milestones', title: 'Milestones', items: [{ id: 'first', label: 'First', state: 'open' }] }],
      headline: { block_id: 'milestones', deadline: '2026-07-01' },
    } });
    const context = await newContext({ viewport, hasTouch });
    const page = await openPage(context, server, `#/workspace/item/${item.id}`, '[data-manager-view]');
    page.setDefaultTimeout(WAIT_MS);
    const card = page.locator(`.manager-card[data-manager="${item.id}"]`);
    const pageActions = page.locator('[data-page-actions]').first();
    const recap = page.getByRole('button', { name: 'Ask for an update' }).first();
    await page.mouse.move(-5, -5);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const shots = process.env.REGULAR_STAFF_UI_PROOF_DIR;
    const shoot = async (state: string, shown: Page = page) => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await shown.screenshot({ path: join(shots, `web-sidebar-row-${name}-${state}.png`) });
    };
    await expect(recap).toBeVisible();
    await expect(pageActions).toBeVisible();
    const topButton = page.locator('[data-phone-top-button="sidebar"]:visible');
    if (hasTouch) await topButton.tap();
    const rowMenu = page.locator('[data-row-menu]');
    const menuRows = (menu = rowMenu) => menu.locator('[data-page-action]').evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.pageAction));
    const head = card.locator('a.item-head');
    await expect(head).toHaveAttribute('href', `#/workspace/manager/${item.id}`);
    const panel = page.locator('[data-rail-hover-panel]');
    const portrait = card.locator('.item-title .rail-avatar');
    const avatarOpacity = () => portrait.evaluate((node) => getComputedStyle(node).opacity);
    const avatar = portrait.locator('canvas[data-felt]');
    if (name === 'desktop') {
      // The canvas extends past the portrait to let the character tilt. Measure the ink in row coordinates.
      await expect(async () => {
        const { layout, ink } = await avatar.evaluate((canvas: HTMLCanvasElement) => {
          const header = canvas.closest('.identity')!;
          const row = header.getBoundingClientRect();
          const box = canvas.closest('.rail-avatar')!.getBoundingClientRect();
          const title = header.querySelector('.item-name')!.getBoundingClientRect();
          const surface = canvas.getBoundingClientRect();
          const { width, height } = canvas;
          const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
          let left = width, right = 0, top = height, bottom = 0;
          for (let i = 0; i < width * height; i++) {
            if (pixels[4 * i + 3] <= 40) continue;
            const x = i % width, y = Math.floor(i / width);
            left = Math.min(left, x);
            right = Math.max(right, x + 1);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y + 1);
          }
          const across = (x: number) => surface.left - row.left + x * surface.width / width;
          const down = (y: number) => surface.top - row.top + y * surface.height / height;
          return {
            layout: [row.height, box.width, box.left - row.left, title.left - row.left],
            ink: [across(left), down(top), across(right), down(bottom)],
          };
        });
        expect(layout).toEqual([48, 38, 12, 60]);
        // The first Manager is the wizard. Allow one CSS pixel for antialiasing.
        const edges = [13, 5, 48, 41];
        ink.forEach((value, i) => expect(Math.abs(value - edges[i]), `painted edges ${ink}`).toBeLessThanOrEqual(1));
      }).toPass({ timeout: WAIT_MS });
      const unread = await newContext({ viewport });
      await unread.route((url) => decodeURIComponent(url.href).includes('/api/avatars'), (route) => route.abort());
      const uncoloured = await openPage(unread, server, `#/workspace/item/${item.id}`, '[data-manager-view]');
      const bare = uncoloured.locator(`.manager-card[data-manager="${item.id}"]`);
      await expect(bare.locator('.item-title')).toHaveText('Row links');
      await expect(bare.locator('canvas[data-felt]')).toHaveCount(0);
      const room = await bare.locator('a.item-head').evaluate((link) => {
        const text = document.createRange();
        text.selectNodeContents(link.querySelector('.item-title')!);
        return text.getClientRects()[0].left - link.getBoundingClientRect().left;
      });
      expect(room).toBe(0);
      await expect(head).toHaveAttribute('aria-current', 'page');
      await expect.poll(avatarOpacity).toBe('1');
      // The color of the scroll bar changes as the pointer enters the list. It inherits, so the rows must not take it.
      const list = await page.locator('.active-work-scroll').evaluate((scroll) => {
        const { left, width, bottom } = scroll.getBoundingClientRect();
        for (let i = 0; i < 200; i++) scroll.append(Object.assign(document.createElement('p'), { textContent: 'Row', className: 'extra-row' }));
        return { x: left + width / 2, y: bottom - 20 };
      });
      expect(await mostRestyled(page, async () => {
        await page.mouse.move(list.x, list.y);
        await expect(page.locator('.active-work-scroll:hover')).toBeAttached();
      })).toBeLessThan(100);
      // While a mark in the list turns, no row changes. The highlight then uses the open row that it knows.
      expect(await page.locator('.active-work-scroll').evaluate(async (scroll) => {
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const search = Element.prototype.querySelector;
        let searches = 0;
        Element.prototype.querySelector = function (this: Element, selector: string) {
          if (selector.includes('.item-head[aria-current')) searches += 1;
          return search.call(this, selector);
        } as typeof search;
        for (let turn = 0; turn < 10; turn++) {
          scroll.lastElementChild!.className = `extra-row turn-${turn}`;
          await frame();
        }
        const still = searches;
        scroll.lastElementChild!.remove();
        await frame();
        await frame();
        Element.prototype.querySelector = search;
        return { still, afterAChange: searches > still };
      })).toEqual({ still: 0, afterAChange: true });
      await page.locator('.extra-row').evaluateAll((rows) => rows.forEach((row) => row.remove()));
      await page.mouse.move(-5, -5);
    }
    if (name === 'touch') {
      // A long press on a phone sends a touch contextmenu.
      const stopped = await head.evaluate((node) => {
        const press = new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'touch' });
        node.dispatchEvent(press);
        return press.defaultPrevented;
      });
      expect(stopped).toBe(true);
      await expect(rowMenu).toHaveCount(0);

      // Only a real browser has its own history, and takes a finger away from the page for a scroll.
      const sidebar = page.locator('.workspace-rail');
      const place = `#/workspace/manager/${item.id}`;
      await expect(sidebar).toHaveAttribute('data-phone-drawer', 'open');
      await page.goBack();
      await expect(sidebar).toBeHidden();
      const fingers = await context.newCDPSession(page);
      const finger = async (dx: number, dy: number) => {
        const at = { x: 100, y: 300 };
        await fingers.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        for (let step = 1; step <= 10; step += 1)
          await fingers.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + dx * step / 10, y: at.y + dy * step / 10 }] });
        await fingers.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      await finger(40, 160);
      await expect(sidebar).toBeHidden();
      await finger(240, 20);
      await expect(sidebar).toHaveAttribute('data-phone-drawer', 'open');
      await head.tap();
      await expect(sidebar).toBeHidden();
      // Only a moving page exposes a box that shrinks to the part of the page still on screen.
      const frame = page.locator('[data-page-frame]');
      const boxPositions = frame.evaluate(async (frame) => {
        const positions = new Set<string>();
        do {
          for (const box of frame.querySelectorAll('[data-conversation-composer]')) {
            const page = box.closest('.board-workspace-right')!.getBoundingClientRect();
            const rect = box.getBoundingClientRect();
            positions.add([rect.left - page.left, rect.width, page.bottom - rect.bottom].map(Math.round).join(','));
          }
          await new Promise(requestAnimationFrame);
        } while (!frame.querySelector(':scope > section [data-conversation-state="opened"]') || frame.hasAttribute('data-phone-page-moves'));
        return [...positions];
      });
      await page.locator('[data-conversation-expand]:visible').first().tap();
      const conversation = page.locator('.board-workspace-right:not([data-page-copy]) [data-conversation-state]');
      await expect(conversation).toHaveAttribute('data-conversation-state', 'opened');
      expect(await boxPositions).toHaveLength(1);
      await page.goBack();
      await expect(conversation).toHaveAttribute('data-conversation-state', 'rest');
      expect(new URL(page.url()).hash).toBe(place);
    }
    if (name === 'desktop') {
      await pageActions.click();
      await expect(page.locator('[data-page-actions-menu]:not([data-row-menu])')).toBeVisible();
      const pageRows = await menuRows(page.locator('[data-page-actions-menu]:not([data-row-menu])'));
      await page.keyboard.press('Escape');
      await head.click({ button: 'right' });
      await expect(rowMenu).toBeVisible();
      expect(await menuRows()).toEqual(['open-new-tab', 'copy-link', ...pageRows]);
      expect(pageRows).toEqual(['settle', 'archive', 'move', 'delete']);
      await shoot('row-menu-manager');
      await page.keyboard.press('Escape');
      await expect(rowMenu).toHaveCount(0);
      // Its Manager reviews it, because the app reads the User's first Review card before a press.
      const ticket = await api.post(server, '/api/tickets', {
        title: 'Chart the north pier', worker_type: 'coding', brief: 'Agreed brief.', manager: { kind: 'manager', id: item.id },
        ceiling_holder: { kind: 'manager', id: item.id },
      });
      const address = `#/workspace/manager/${item.id}/${ticket.id}`;
      const row = card.locator(`a.worker-row[data-ticket-id="${ticket.id}"]`);
      await expect(row).toHaveAttribute('href', address);
      const [tab] = await Promise.all([context.waitForEvent('page'), row.click({ modifiers: ['ControlOrMeta'] })]);
      await tab.waitForSelector(`section[data-screen="ticket"][data-ticket-id="${ticket.id}"]`, { timeout: WAIT_MS });
      expect(new URL(tab.url()).hash).toBe(address);
      await expect(tab.locator(`.board-workspace-left a.worker-row[data-ticket-id="${ticket.id}"]`)).toHaveAttribute('aria-current', 'page', { timeout: WAIT_MS });
      await shoot('new-tab', tab);
      await tab.close();
      expect(new URL(page.url()).hash).not.toContain(String(ticket.id));
      // A press elsewhere ends the wait, so a slow load never opens the menu late at the old
      // place.
      const body = `/api/resource-body?key=${encodeURIComponent(`/api/tickets/${ticket.id}/workspace`)}`;
      const detail = (url: URL) => url.href.includes(body);
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      await page.route(detail, async (route) => { await held; await route.continue(); });
      const loaded = page.waitForResponse((response) => response.url().includes(body));
      await row.click({ button: 'right' });
      await page.mouse.click(700, 600);
      release();
      await loaded;
      await page.unroute(detail);
      await page.waitForTimeout(300);
      await expect(rowMenu).toHaveCount(0);
      await row.click();
      await expect(page.locator(`section[data-screen="ticket"][data-ticket-id="${ticket.id}"]`)).toBeVisible();
      expect(context.pages()).toHaveLength(1);
      await expect.poll(avatarOpacity).toBe('0.94');
      await page.mouse.move(-5, -5);
      const paint = () => avatar.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
      await page.emulateMedia({ reducedMotion: 'reduce' });
      // The media change repaints the portrait at rest on the next frame.
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
      const rest = await paint();
      await row.hover();
      await expect(panel).toHaveClass(/visible/);
      expect(await paint()).toBe(rest);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await row.hover({ position: { x: 30, y: 10 } });
      await expect.poll(async () => await paint() !== rest).toBe(true);
      await expect.poll(avatarOpacity).toBe('0.94');
      expect(await card.evaluate(node => node.querySelector('.worker-row')!.getBoundingClientRect().top
        - node.querySelector('.identity')!.getBoundingClientRect().bottom)).toBeCloseTo(2, 0);
      await expect(panel.locator('.title-text')).toHaveText('Chart the north pier');
      await expect(panel).toHaveClass(/visible/);
      await expect(panel.locator('.headline-tag')).toHaveCount(0);
      await card.locator('.identity').hover();
      await expect(panel.locator('.title-text')).toHaveText('Row links');
      const tag = panel.locator('.title > .headline-tag');
      await expect(tag).toHaveText('Off track');
      await expect(tag).toHaveAttribute('data-headline-status', 'bad');
      await tag.click();
      await expect.poll(() => new URL(page.url()).hash).toBe(`#/workspace/manager/${item.id}`);
      await expect(panel).not.toHaveClass(/visible/);
      await expect(page.locator('[data-block-id="milestones"]:not([data-supplementary])')).toBeInViewport();
      await page.mouse.move(-5, -5);
      await expect.poll(avatarOpacity).toBe('1');
      // Only browser input can prove that a drag keeps the Worker and does not follow the link.
      const neighbor = await api.post(server, '/api/managers', { title: 'Garden', project_id: project.id });
      const other = page.locator(`.manager-card[data-manager="${neighbor.id}"] .item-head`);
      await expect(other).toBeVisible();
      const list = page.locator('.active-work-scroll');
      const positions = () => list.locator('[data-manager]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-manager')));
      const onScreen = () => list.locator('[data-manager]').evaluateAll(nodes => nodes
        .map(node => ({ id: node.getAttribute('data-manager'), top: node.getBoundingClientRect().top }))
        .sort((a, b) => a.top - b.top).map(({ id }) => id));
      const drag = async () => {
        const start = (await other.boundingBox())!;
        const end = (await head.boundingBox())!;
        await page.mouse.move(start.x + 50, start.y + 20);
        await page.mouse.down();
        await page.mouse.move(end.x + 50, end.y + 10, { steps: 6 });
        await expect.poll(onScreen).toEqual([neighbor.id, item.id]);
        // A new order in the page lays out every card, so it waits for the drop.
        expect(await positions()).toEqual([item.id, neighbor.id]);
      };
      const place = page.url();
      await drag();
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await expect.poll(onScreen).toEqual([item.id, neighbor.id]);
      await drag();
      const saved = page.waitForResponse(r => r.url().endsWith(`/managers/${neighbor.id}/order`) && r.ok());
      await page.mouse.up();
      expect((await saved).request().postDataJSON()).toEqual({ before: item.id });
      await expect(row).toBeVisible();
      expect(page.url()).toBe(place);
      await expect.poll(async () => (await api.get(server, '/api/managers?detail=summary')).managers[0].id).toBe(neighbor.id);
      await page.mouse.move(-5, -5);
      const restored = page.waitForResponse(r => r.url().endsWith(`/managers/${neighbor.id}/order`) && r.ok());
      await other.press('Alt+ArrowDown');
      expect((await restored).request().postDataJSON()).toEqual({ after: item.id });
      await expect.poll(positions).toEqual([item.id, neighbor.id]);
      await expect(other).toBeFocused();
      await row.click({ button: 'right' });
      await expect(rowMenu.locator('[data-page-action="backlog"]')).toBeVisible();
      expect(await menuRows()).toEqual(['open-new-tab', 'copy-link', 'backlog', 'move', 'memory', 'starting-branch', 'cleanup', 'delete']);
      await shoot('row-menu-ticket');
      await rowMenu.locator('[data-page-action="backlog"]').click();
      await expect.poll(async () => (await api.get(server, `/api/tickets?detail=full&id=${ticket.id}`)).is_backlogged).toBe(true);
      // Delete sends the agreement of its dialog, so the server can refuse when the Tickets changed.
      const { confirmation } = await api.get(server, `/api/managers/${item.id}/deletion`);
      await head.click({ button: 'right' });
      await rowMenu.locator('[data-page-action="delete"]').click();
      const dialog = page.locator('dialog[data-manager-deletion]');
      await dialog.getByRole('radio', { name: 'Delete it too' }).check();
      const [asked] = await Promise.all([
        page.waitForRequest((request) => request.method() === 'DELETE'),
        dialog.getByRole('button', { name: 'Delete Manager and 1 task' }).click(),
      ]);
      expect(new URL(asked.url()).searchParams.get('confirmation')).toBe(confirmation);
      await proveBlackAndWhite(server, () => newContext({ viewport: { width: 1280, height: 900 } }));
    }
  });
}
