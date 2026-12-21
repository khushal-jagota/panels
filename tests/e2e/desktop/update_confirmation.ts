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

/** Compare the visible crop in each real renderer, including the dialog's normal dim.
 * Average small tiles so a blink or a glance does not count as a new portrait. */
async function checkFrame(page: Page, evidence: string, name: string, reference: string, source = page, dim = false) {
  assert.equal(await page.locator('[data-update-cover][open], [data-update-pause][open]').count(), 0, name);
  assert.equal(await source.locator('[data-update-cover][open]').count(), 0, name);
  const frame = await source.screenshot({ path: join(evidence, name + '.png'), scale: 'css' });
  const difference = await page.evaluate(async ({ reference, frame, dim }) => {
    const square = document.querySelector('[data-final-square]')!.getBoundingClientRect();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    async function pixels(data: string, shade: boolean) {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      ctx.drawImage(image, square.left, square.top, Math.min(square.right, innerWidth) - square.left,
        Math.min(square.bottom, innerHeight) - square.top, 0, 0, 32, 32);
      if (shade) {
        ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--scrim').trim();
        ctx.fillRect(0, 0, 32, 32);
      }
      return ctx.getImageData(0, 0, 32, 32).data;
    }
    const before = await pixels(reference, dim);
    const after = await pixels(frame, false);
    return after.reduce((sum, value, i) => sum + Math.abs(value - before[i]!), 0) / (32 * 32 * 3);
  }, { reference, frame: frame.toString('base64'), dim });
  assert(difference < 14, name + ': blank or changed portrait, mean channel difference ' + difference);
}

export async function checkDismissals(workspace: Page, evidence: string,
  hold: (slow: boolean) => void, assertIdle: () => void) {
  const composer = workspace.getByRole('textbox', { name: 'Message the Boss' });
  await composer.fill(draft);
  await workspace.locator('[data-final-square] canvas[style*="width"]').waitFor();
  const original = await workspace.evaluateHandle(() => document.querySelector('[data-final-square]'));
  const reference = (await workspace.screenshot({ path: join(evidence, 'workspace.png'), scale: 'css' })).toString('base64');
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
    const dialog = modal.getByRole('dialog', { name: 'Update Personnel?' });
    await dialog.waitFor();
    // An open dialog can still have a nearly transparent scrim. Compare the settled colors.
    await dialog.evaluate(async element => {
      await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
    });
    await checkFrame(workspace, evidence, action + '-dialog', reference, modal, true);
    assertIdle();
    const closed = modal.waitForEvent('close');
    if (action === 'save-failure') {
      // Fail a real restart copy. The next update uses the original IndexedDB method.
      await workspace.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name !== 'copies') return put.apply(this, args);
          IDBObjectStore.prototype.put = put;
          throw new DOMException('Proof storage full', 'QuotaExceededError');
        };
      });
      await dialog.getByRole('button', { name: 'Update', exact: true }).click();
      await modal.getByText(/could not save your edits/).waitFor();
      await modal.getByRole('button', { name: 'Continue' }).click();
    } else if (action === 'cancel') await dialog.getByRole('button', { name: 'Cancel' }).click();
    else await modal.keyboard.down('Escape').catch(error => { if (!modal.isClosed()) throw error; });
    await workspace.waitForFunction(() => !document.documentElement.inert && document.hasFocus());
    await closed;
    assert(await original.evaluate(node => node === document.querySelector('[data-final-square]')));
    assert(await workspace.evaluate(() => document.activeElement?.matches('[data-status-action]')));
    assert.equal(await composer.inputValue(), draft);
    await checkFrame(workspace, evidence, action + '-returned', reference);
    assertIdle();
  }
}
