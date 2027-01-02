import type { Locator } from '@playwright/test';
import { api, captureSuccess, expect, openPage, test } from './support/fixtures.ts';
import { mostRestyled } from './support/styles.ts';

function appRegionAtCenter(locator: Locator): Promise<string> {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    let effectiveRegion = 'none';
    // Electron applies drag regions in document order, so the last matching region at a point
    // wins.
    for (const candidate of document.querySelectorAll('*')) {
      const style = getComputedStyle(candidate);
      const region = style.getPropertyValue('app-region');
      if ((region !== 'drag' && region !== 'no-drag') || style.visibility !== 'visible') continue;
      const bounds = candidate.getBoundingClientRect();
      if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
        effectiveRegion = region;
      }
    }
    return effectiveRegion;
  });
}

test('the Mac sidebar button stays outside the drag region when the sidebar closes', async ({
  railServer,
  newContext,
}) => {
  const project = await api.post(railServer, '/api/projects', { name: 'Sidebar drag proof' });
  // This name moves below the portrait at 288px and fits beside it one large key step later.
  const manager = await api.post(railServer, '/api/managers', { title: 'CommunicationsHub', project_id: project.id });
  const context = await newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    localStorage.setItem('panels.rail-focus', '2');
    localStorage.setItem('panels.workspace.rail-width', '320');
    const mark = () => document.documentElement.toggleAttribute('data-desktop-window', true);
    if (document.documentElement) mark();
    else document.addEventListener('readystatechange', mark, { once: true });
  });

  const page = await openPage(context, railServer, `#/workspace/item/${manager.id}`, '[data-stage-top-line]');
  const button = page.locator('[data-stage-sidebar-button]');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(await appRegionAtCenter(button), 'shown sidebar button').toBe('no-drag');

  const grip = page.getByRole('separator', { name: 'Resize workspace panel' });
  const header = page.locator(`.manager-card[data-manager="${manager.id}"] .identity`);
  const art = header.locator('.print svg').first();
  await expect(art).toBeAttached();
  const original = await art.elementHandle();
  const box = (await grip.boundingBox())!;
  const start = box.x + 2;
  await page.mouse.move(start, box.y + 90);
  await page.mouse.down();
  await page.mouse.move(start - 80, box.y + 90);
  await expect(grip).toHaveAttribute('aria-valuenow', '288');
  await expect(header).toHaveAttribute('data-stacked', '');
  const portrait = header.locator('.rail-avatar');
  const name = header.locator('.item-name');
  await expect.poll(async () => (await name.boundingBox())!.y - (await portrait.boundingBox())!.y).toBeGreaterThan(60);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('panels.workspace.rail-width'))).toBe('288');
  expect(await name.evaluate((node) => node.getAnimations().some((a) => a instanceof CSSTransition && a.transitionProperty === 'transform'))).toBe(false);

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await header.evaluate((node) => node.addEventListener('transitionrun', (event) => {
    const { target, propertyName } = event as TransitionEvent;
    if (target === node && propertyName === 'height') node.setAttribute('data-resized', '');
    if (target === node.querySelector('.item-name') && propertyName === 'transform') node.setAttribute('data-slid', '');
  }));
  await grip.press('Shift+ArrowRight');
  await expect(grip).toHaveAttribute('aria-valuenow', '312');
  await expect(header).not.toHaveAttribute('data-stacked', '');
  await expect(header).toHaveAttribute('data-slid', '');
  await expect(header).toHaveAttribute('data-resized', '');
  await expect.poll(async () => (await name.boundingBox())!.x - (await portrait.boundingBox())!.x).toBeGreaterThan(75);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  // A card keeps a drawing for each of its two layouts. The colors change on the one in view only.
  const drawings = await header.locator('.print svg').evaluateAll((both) => both.map((svg) => svg.querySelectorAll('*').length));
  expect(drawings).toHaveLength(2);
  await page.mouse.move(700, 850);
  expect(await mostRestyled(page, () => header.hover())).toBeLessThan(drawings[0] + drawings[1]);

  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(await appRegionAtCenter(button), 'hidden sidebar button').toBe('no-drag');
  const topLine = page.locator('[data-stage-top-line]');
  expect(await appRegionAtCenter(topLine), 'empty part of the top line').toBe('drag');
  await captureSuccess(page, 'mac-sidebar-hidden.png');
  // Another app takes the focus: the top line dims, and the page under it is not styled again.
  await page.locator('[data-page-frame]').evaluate((frame) => { for (let i = 0; i < 200; i++) frame.append(document.createElement('i')); });
  const colour = () => topLine.locator('.stage-top-line-content *').evaluateAll((all) => all.map((node) => getComputedStyle(node).color).join());
  const bright = await colour();
  expect(await mostRestyled(page, async () => {
    await page.evaluate(() => document.documentElement.toggleAttribute('data-window-inactive', true));
    await expect.poll(colour).not.toBe(bright);
  })).toBeLessThan(100);
  await page.evaluate(() => document.documentElement.toggleAttribute('data-window-inactive', false));
  await expect.poll(colour).toBe(bright);

  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
});
