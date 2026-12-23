import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

export async function openOffer(workspace: Page) {
  const opening = workspace.context().waitForEvent('page');
  await workspace.evaluate(() => document.querySelector<HTMLElement>('[data-status-action=install], #update')!.focus());
  await workspace.keyboard.press('Enter');
  const modal = await opening;
  await modal.waitForURL('panels://update/');
  await modal.waitForFunction(() => document.hasFocus() && document.querySelector<HTMLImageElement>('img.backdrop')?.naturalWidth);
  return modal;
}

export const draft = 'Keep the studio open until Friday.';

async function checkFrame(page: Page, evidence: string, name: string, reference: string, source = page, dim = false) {
  assert.equal(await page.locator('[data-update-cover][open], [data-update-pause][open]').count(), 0, name);
  assert.equal(await source.locator('[data-update-cover][open]').count(), 0, name);
  const frame = await source.screenshot({ path: join(evidence, name + '.png'), scale: 'css' });
  const dialog = dim ? await source.locator('[data-update-confirm][open]').boundingBox() : null;
  if (dim) assert(dialog);
  const difference = await page.evaluate(async ({ reference, frame, dialog }) => {
    const square = document.querySelector('[data-final-square]')!.getBoundingClientRect();
    const width = Math.min(square.right, innerWidth) - square.left;
    const height = Math.min(square.bottom, innerHeight) - square.top;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    async function pixels(data: string, shade: boolean) {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      ctx.drawImage(image, square.left, square.top, width, height, 0, 0, 32, 32);
      if (shade) {
        ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--scrim').trim();
        ctx.fillRect(0, 0, 32, 32);
      }
      return ctx.getImageData(0, 0, 32, 32).data;
    }
    const before = await pixels(reference, !!dialog);
    const after = await pixels(frame, false);
    let sum = 0, channels = 0;
    for (let tile = 0; tile < 32 * 32; tile++) {
      const x = square.left + (tile % 32 + 0.5) * width / 32;
      const y = square.top + (Math.floor(tile / 32) + 0.5) * height / 32;
      if (dialog && x >= dialog.x && x <= dialog.x + dialog.width && y >= dialog.y && y <= dialog.y + dialog.height) continue;
      for (let i = 4 * tile; i < 4 * tile + 3; i++) {
        sum += Math.abs(after[i]! - before[i]!);
        channels++;
      }
    }
    return sum / channels;
  }, { reference, frame: frame.toString('base64'), dialog });
  assert(difference < 14, name + ': blank or changed portrait, mean channel difference ' + difference);
}

export async function checkDismissals(workspace: Page, evidence: string,
  hold: (slow: boolean) => void, assertIdle: () => void) {
  const composer = workspace.getByRole('textbox', { name: 'Message the Boss' });
  await composer.fill(draft);
  await workspace.locator('[data-final-square] canvas[style*="width"]').waitFor();
  const original = await workspace.evaluateHandle(() => document.querySelector('[data-final-square]'));
  const reference = (await workspace.screenshot({ path: join(evidence, 'workspace.png'), scale: 'css' })).toString('base64');
  async function checkReturned(action: string) {
    await workspace.waitForFunction(() => !document.documentElement.inert && document.hasFocus());
    assert(await original.evaluate(node => node === document.querySelector('[data-final-square]')));
    assert(await workspace.evaluate(() => document.activeElement?.matches('[data-status-action]')));
    assert.equal(await composer.inputValue(), draft);
    await checkFrame(workspace, evidence, action + '-returned', reference);
    assertIdle();
  }
  for (const action of ['cancel', 'escape', 'save-failure']) {
    hold(true);
    const modal = await openOffer(workspace);
    assert(await workspace.evaluate(() => document.documentElement.inert));
    await assert.rejects(workspace.evaluate(() =>
      (window as unknown as { panels: { desktopUpdate(action: string): Promise<unknown> } }).panels.desktopUpdate('confirm')),
      /Only the bundled update page/);
    await modal.waitForTimeout(600);
    await checkFrame(workspace, evidence, action + '-slow', reference, modal);
    hold(false);
    const dialog = modal.getByRole('dialog', { name: 'Update Regular Staff?' });
    await dialog.waitFor();
    await dialog.evaluate(async element => {
      await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
    });
    await checkFrame(workspace, evidence, action + '-dialog', reference, modal, true);
    assertIdle();
    const closed = modal.waitForEvent('close');
    if (action === 'save-failure') {
      await workspace.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name !== 'copies') return put.apply(this, args);
          IDBObjectStore.prototype.put = put;
          throw new DOMException('Proof storage full', 'QuotaExceededError');
        };
      });
      await dialog.getByRole('button', { name: 'Update', exact: true }).click();
      await modal.getByText(/could not save edits/).waitFor();
      await modal.getByRole('button', { name: 'Continue' }).click();
    } else if (action === 'cancel') await dialog.getByRole('button', { name: 'Cancel' }).click();
    else await modal.keyboard.down('Escape').catch(error => { if (!modal.isClosed()) throw error; });
    await closed;
    await checkReturned(action);
  }

  const stall = await workspace.context().addInitScript(() => {
    if (location.href === 'panels://update/') HTMLImageElement.prototype.decode = () => new Promise(() => {});
  });
  const modal = await openOffer(workspace);
  await stall.dispose();
  assert(await workspace.evaluate(() => document.documentElement.inert));
  await modal.waitForEvent('close', { timeout: 12_000 });
  await checkReturned('stall');
  // Electron intercepts the update navigation. Read the original document after focus returns.
  await workspace.waitForFunction(() => Array.from(document.querySelectorAll<HTMLElement>('[role="alert"]'))
    .some(alert => alert.getClientRects().length && alert.innerText.includes('could not open the Mac update')));
}
