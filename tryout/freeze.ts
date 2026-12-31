// Temporary: writes one closed page from the invented home. It has no server, no login and no real data.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const R = import.meta.dirname + '/..', OUT = process.env.TRYOUT_PAGE!;
const { chromium } = createRequire(`${R}/tests/e2e/package.json`)('@playwright/test');
const { build } = await import(createRequire(createRequire(`${R}/web/package.json`).resolve('vite')).resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { home } = await import('./home.ts');
const { stopServer } = await import(`${R}/tests/e2e/support/server.ts`);
const built = await build({ configFile: false, logLevel: 'error', root: R, resolve: { alias: [{ find: './sidebarFeel.svelte', replacement: `${R}/tryout/feel.ts` }] }, build: { write: false, minify: true, lib: { entry: `${R}/tryout/page.ts`, formats: ['iife'], name: 'tryout' } } });
const script = [built].flat()[0].output[0].code as string;
const { server, managers } = await home();
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('panels.rail-focus', '2'));
  const page = await context.newPage(); page.setDefaultTimeout(10_000);
  await page.goto(`${server.base}/#/workspace/manager/${managers[0]}`);
  await page.waitForSelector('[data-manager-view]'); await page.waitForTimeout(2500);
  await page.locator('.page-frame button:enabled', { hasText: 'Open' }).last().click();
  await page.getByText('Part 8.6').last().waitFor();
  // Each Manager draws its picture only when it comes into view.
  const list = page.locator('[data-active-work-scroll]');
  for (let y = 0; y <= 1400; y += 300) { await list.evaluate((n: Element, y: number) => { n.scrollTop = y; }, y); await page.waitForTimeout(250); }
  await list.evaluate((n: Element) => { n.scrollTop = 0; }); await page.waitForTimeout(500);
  await page.locator('[data-feel-choice="key"]').click(); await page.waitForTimeout(300);
  const glyph = await page.locator('[data-stage-sidebar-button] svg').evaluate((n: Element) => n.outerHTML);
  await page.locator('[data-feel-choice="now"]').click(); await page.mouse.move(700, 500); await page.waitForTimeout(500);
  const made = await page.evaluate(async () => {
    const loaded = new Set(performance.getEntriesByType('resource').map((e) => e.name));
    const inline = async (url: string) => { let blob = await (await fetch(url)).blob();
      // A large picture shows small, so its copy can be small too.
      if (/^image\/(png|webp|jpeg)/.test(blob.type) && blob.size > 60_000) { const bitmap = await createImageBitmap(blob), by = Math.min(1, 700 / bitmap.width), to = new OffscreenCanvas(bitmap.width * by, bitmap.height * by); to.getContext('2d')!.drawImage(bitmap, 0, 0, to.width, to.height); blob = await to.convertToBlob({ type: 'image/webp', quality: 0.86 }); } return new Promise<string>((done) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.readAsDataURL(blob); }); };
    const css: string[] = [];
    for (const sheet of [...document.styleSheets]) { let text = [...sheet.cssRules].map((r) => r.cssText).join('\n'); const base = sheet.href ?? location.href;
      for (const [whole, , url] of new Set([...text.matchAll(/url\((["']?)([^"')]+)\1\)/g)])) if (!/^(data:|#)/.test(url)) { try { if (!loaded.has(new URL(url, base).href)) throw 0; text = text.replaceAll(whole, `url("${await inline(new URL(url, base).href)}")`); } catch { text = text.replaceAll(whole, 'url("data:,")'); } }
      css.push(text); }
    for (const canvas of document.querySelectorAll('canvas')) { try { canvas.dataset.still = canvas.toDataURL('image/webp', 0.94); } catch {} }
    for (const image of document.querySelectorAll('img')) if (!image.src.startsWith('data:')) image.setAttribute('src', await inline(image.src));
    for (const styled of document.querySelectorAll<HTMLElement>('[style*="url("]')) { const text = styled.getAttribute('style')!, url = /url\(["']?([^"')]+)/.exec(text)![1]; if (!url.startsWith('data:')) styled.setAttribute('style', text.replace(url, await inline(new URL(url, location.href).href))); }
    for (const box of document.querySelectorAll('textarea, input')) box.setAttribute('readonly', '');
    for (const link of document.querySelectorAll('a[href]')) link.setAttribute('href', '#');
    const root = document.documentElement;
    return { css: css.join('\n').replaceAll('</style', '<\\/style'), attributes: [...root.attributes].filter((a) => a.name !== 'data-theme').map((a) => `${a.name}="${a.value.replaceAll('"', '&quot;')}"`).join(' '), app: document.querySelector('#app')!.outerHTML };
  });
  const app = made.app.replace(/<script[\s\S]*?<\/script>/g, '');
  const html = `<!doctype html>
<html ${made.attributes} data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sidebar button try-out</title>
<script>document.documentElement.dataset.theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";</script>
<style>${made.css}</style></head><body>${app}<template id="glyph-key">${glyph}</template><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`;
  writeFileSync(OUT, html);
  console.log('bytes', html.length, 'addresses left', [...new Set([...html.matchAll(/(?:src|href)="(\/[^"]*)"|url\("?(\/[^")]*)/g)].map((m) => m[1] ?? m[2]))].slice(0, 10), /\/api\//.test(html));
} finally { await browser.close(); await stopServer(server); }
process.exit(0);
