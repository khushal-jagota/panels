import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

type Log = (message: string) => void;

/** Each step stands alone, so that one failure hides neither the others nor the first error. */
async function showWhyNoWindow(workspace: Page, evidence: string, log: Log) {
  const steps: [string, () => unknown][] = [
    ['picture of the screen', () => execFileSync('/usr/sbin/screencapture', ['-x', join(evidence, 'no-update-window-screen.png')], { timeout: 10_000 })],
    ['open pages', () => log(`No update window. Open pages: ${workspace.context().pages().map(page => page.url()).join(', ')}`)],
    ['picture of the app', () => workspace.screenshot({ path: join(evidence, 'no-update-window-app.png'), timeout: 10_000 })],
    ['focus', async () => log(`Focus: ${await Promise.race([
      workspace.evaluate(() => {
        const name = (node: Element | null) => node && [node.tagName.toLowerCase(), ...['id', 'class', 'aria-label', 'data-status-action']
          .filter(key => node.hasAttribute(key)).map(key => `${key}="${node.getAttribute(key)}"`)].join(' ');
        const button = document.querySelector<HTMLButtonElement>('[data-status-action=install], #update');
        return JSON.stringify({ element: name(document.activeElement), windowHasFocus: document.hasFocus(), inert: document.documentElement.inert,
          button: name(button), buttonDisabled: button?.disabled,
          alerts: Array.from(document.querySelectorAll<HTMLElement>('[role="alert"]')).filter(alert => alert.getClientRects().length).map(alert => alert.innerText) });
      }),
      new Promise(resolve => setTimeout(resolve, 5_000, 'the page did not answer')),
    ])}`)],
  ];
  for (const [name, step] of steps) {
    try { await step(); }
    catch (error) { log(`No ${name}: ${String(error).split('\n')[0]}`); }
  }
}

async function pressUpdate(workspace: Page, evidence: string, log: Log) {
  const opening = workspace.context().waitForEvent('page');
  // The app gives Enter to the page, not to a button that gets the focus within 500 ms after a mouse press.
  await workspace.waitForTimeout(600);
  await workspace.evaluate(() => document.querySelector<HTMLElement>('[data-status-action=install], #update')!.focus());
  await workspace.keyboard.press('Enter');
  const modal = await opening.catch(async error => {
    await showWhyNoWindow(workspace, evidence, log);
    throw error;
  });
  // The last app with the old ID still uses the earlier address.
  await modal.waitForURL(/^(regularstaff|panels):\/\/update\/$/);
  return modal;
}

export async function openOffer(workspace: Page, evidence: string, log: Log) {
  const modal = await pressUpdate(workspace, evidence, log);
  await checkPicture(modal);
  return modal;
}

async function checkPicture(modal: Page) {
  await modal.waitForFunction(() => document.hasFocus() && document.querySelector<HTMLImageElement>('img.backdrop')?.naturalWidth);
}

async function waitForConfirmation(workspace: Page, modal: Page, log: (message: string) => void, assertIdle: () => void) {
  const dialog = modal.getByRole('dialog', { name: 'Update Regular Staff?' });
  try {
    await dialog.waitFor({ timeout: 12_000 });
  } catch (error) {
    for (const page of [workspace, modal]) {
      if (page.isClosed()) { log('Page closed before dialog.'); continue; }
      const state = await page.evaluate(async () => {
        let frameCallback = false;
        requestAnimationFrame(() => { frameCallback = true; });
        await new Promise(resolve => setTimeout(resolve, 500));
        return { host: location.host, width: innerWidth, height: innerHeight, frameCallback,
          visible: document.visibilityState, focused: document.hasFocus(), inert: document.documentElement.inert,
          picture: document.querySelector<HTMLImageElement>('img.backdrop')?.naturalWidth,
          dialog: !!document.querySelector('[data-update-confirm][open]') };
      });
      log(JSON.stringify(state));
    }
    assertIdle();
    throw error;
  }
  return dialog;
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
  hold: (slow: boolean) => void, assertIdle: () => void, log: (message: string) => void) {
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
  // A hidden child can report focus and image dimensions but have no frame to capture.
  // Check a normal press before holding replies or taking a screenshot of the child.
  for (const action of ['normal', 'cancel', 'escape', 'save-failure']) {
    if (action === 'normal') log('Pressing Update with immediate replies.');
    else hold(true);
    const modal = await pressUpdate(workspace, evidence, log);
    assert(await workspace.evaluate(() => document.documentElement.inert));
    await assert.rejects(workspace.evaluate(() =>
      (window as unknown as { regularStaff: { desktopUpdate(action: string): Promise<unknown> } }).regularStaff.desktopUpdate('confirm')),
      /Only the bundled update page/);
    if (action !== 'normal') {
      await checkPicture(modal);
      await modal.waitForTimeout(600);
      await checkFrame(workspace, evidence, action + '-slow', reference, modal);
      hold(false);
    }
    const dialog = await waitForConfirmation(workspace, modal, log, assertIdle);
    if (action === 'normal') await checkPicture(modal);
    await dialog.evaluate(async element => {
      await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
    });
    await checkFrame(workspace, evidence, action + '-dialog', reference, modal, true);
    assertIdle();
    if (action === 'save-failure') {
      await workspace.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name !== 'copies') return put.apply(this, args);
          IDBObjectStore.prototype.put = put;
          throw new DOMException('Proof storage full', 'QuotaExceededError');
        };
      });
      // The bridge is frozen. Observe the page's actual replies without changing their order.
      await modal.evaluate(() => {
        const all = Promise.all;
        let failed = false;
        Promise.all = new Proxy(all, {
          apply(target, receiver, args) {
            const result = Reflect.apply(target, receiver, args);
            void result.then(([reply]: [{ phase?: string }]) => {
              if (reply?.phase === 'failed') failed = true;
              else if (failed && reply?.phase === 'offer') {
                Promise.all = all;
                document.documentElement.dataset.offerAfterFailure = 'yes';
              }
            }, () => {});
            return result;
          },
        });
      });
      await dialog.getByRole('button', { name: 'Update', exact: true }).click();
      await modal.waitForFunction(() => document.documentElement.dataset.offerAfterFailure === 'yes');
      log('The status reply offered the update again after the save failure.');
      await modal.screenshot({ path: join(evidence, 'save-failure-status.png'), scale: 'css', animations: 'disabled' });
      assert.equal(await dialog.isVisible(), false, 'The old offer replaced the failure');
      assert(await modal.getByText(/could not save edits/).isVisible());
      assert(await modal.getByRole('button', { name: 'Continue' }).isVisible());
    }
    const closed = modal.waitForEvent('close');
    if (action === 'save-failure') await modal.getByRole('button', { name: 'Continue' }).click();
    else if (action === 'cancel' || action === 'normal') await dialog.getByRole('button', { name: 'Cancel' }).click();
    else await modal.keyboard.down('Escape').catch(error => { if (!modal.isClosed()) throw error; });
    await closed;
    await checkReturned(action);
  }

  const stall = await workspace.context().addInitScript(() => {
    if (location.href === 'regularstaff://update/') HTMLImageElement.prototype.decode = () => new Promise(() => {});
  });
  const modal = await openOffer(workspace, evidence, log);
  await stall.dispose();
  assert(await workspace.evaluate(() => document.documentElement.inert));
  await modal.waitForEvent('close', { timeout: 12_000 });
  await checkReturned('stall');
  // Electron intercepts the update navigation. Read the original document after focus returns.
  await workspace.waitForFunction(() => Array.from(document.querySelectorAll<HTMLElement>('[role="alert"]'))
    .some(alert => alert.getClientRects().length && alert.innerText.includes('could not open the Mac update')));
}
