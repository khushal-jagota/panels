import assert from 'node:assert/strict';
import type { Page } from '@playwright/test';

const draft = { destination: 'panels:composer-draft:owner:chief', words: 'proof draft before the iPhone update' };

export async function seedIPhoneDraft(page: Page) {
  await page.evaluate(({ destination, words }) => sessionStorage.setItem(destination, words), draft);
  await page.reload();
}

export async function checkIPhoneDraft(page: Page, phase: string) {
  await page.locator('html[data-regular-staff-ready]').waitFor();
  // The proof server never supplies a navigation permit, so the draft stays staged for this home.
  const matches = await page.evaluate(({ destination, words }) => {
    const scope = document.querySelector<HTMLMetaElement>('meta[name="regular-staff-server-address"]')?.content || location.origin;
    const prefix = 'panels.move:' + encodeURIComponent(scope) + ':';
    return Object.keys(localStorage).some(name => {
      if (!name.startsWith(prefix)) return false;
      const entries: [string, string][] = JSON.parse(localStorage.getItem(name)!);
      return entries.some(([key, text]) => key === destination && text === words);
    });
  }, draft);
  assert(matches, `Missing or changed iPhone draft ${phase}`);
}
