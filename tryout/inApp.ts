// Temporary: opens the closed page in the file view of the app, and checks that it reacts there as the real button does.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
export async function checkInApp({ server, browser, ticketId, file, out }: any) {
  const folder = join(server.root, 'files', 'tickets', ticketId, 'artifacts'); mkdirSync(folder, { recursive: true });
  copyFileSync(file, join(folder, 'sidebar-button.html'));
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage(); page.setDefaultTimeout(10_000);
  const asked: string[] = [];
  page.on('request', (r: any) => { if (r.frame() !== page.mainFrame() && !r.url().startsWith('data:')) asked.push(r.url().replace(server.base, '')); });
  await page.goto(`${server.base}/#/workspace/${ticketId}?source=ticket&ticket=${ticketId}&path=artifacts%2Fsidebar-button.html`);
  await page.waitForSelector('iframe[data-file-preview-html]'); await page.waitForTimeout(2500);
  const frame = await (await page.$('iframe[data-file-preview-html]')).contentFrame();
  const inner = frame.childFrames()[0] ?? frame;
  await inner.waitForSelector('[data-stage-sidebar-button]');
  const spy = (target: any) => target.evaluate(() => { const w = window as any; w.spy = () => { const rows: any[] = []; let on = true, down = 0, seen = -1; const button = document.querySelector('[data-stage-sidebar-button]')!, frame = document.querySelector('.page-frame')!; const at = frame.getBoundingClientRect().left;
    addEventListener('pointerdown', () => { down = performance.now(); seen = 0; }, { once: true, capture: true });
    const f = () => { if (!on) return; if (seen >= 0) { seen++; rows.push({ frame: seen, ms: Math.round(performance.now() - down), moved: Math.abs(frame.getBoundingClientRect().left - at) > 0.3, pressed: button.matches(':active') }); } requestAnimationFrame(f); }; requestAnimationFrame(f); w.done = () => { on = false; return { first: rows.find((r) => r.moved), pressed: rows.find((r) => r.pressed) }; }; }; });
  const report: any = { size: await inner.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, hover: matchMedia('(hover:hover) and (pointer:fine) and (min-width:721px)').matches, button: document.querySelector('[data-stage-sidebar-button]')!.getBoundingClientRect().width })), frameOnScreen: await (await inner.frameElement()).boundingBox() };
  const real = page.locator('[data-stage-sidebar-button]').first(), closed = inner.locator('[data-stage-sidebar-button]');
  const look = (b: any) => b.evaluate((n: HTMLElement) => { const s = getComputedStyle(n); return [s.backgroundColor, s.translate, s.width, s.boxShadow.length].join(' '); });
  await spy(page); await spy(inner);
  const play = async (name: string, target: any, button: any) => {
    const box = (await button.boundingBox())!;
    await page.mouse.move(700, 600); await page.waitForTimeout(350); const rest = await look(button);
    await page.mouse.move(box.x + 16, box.y + 16); await page.waitForTimeout(350); const hover = await look(button);
    const times: any[] = [];
    for (let i = 0; i < 6; i++) { await target.evaluate(() => (window as any).spy()); await page.mouse.down(); await page.waitForTimeout(100); if (!i) times.push(await look(button)); await page.mouse.up(); await page.waitForTimeout(420); times.push(await target.evaluate(() => (window as any).done())); }
    report[name] = { rest, hover, press: times.shift(), firstMoveMs: times.map((t) => t.first?.ms), firstMoveFrame: times.map((t) => t.first?.frame) };
  };
  for (const feel of ['now', 'once', 'key', 'pull']) {
    await inner.locator(`[data-feel-choice="${feel}"]`).click(); await play(`closed ${feel}`, inner, closed);
    await page.evaluate((feel: string) => (document.querySelector(`[data-feel-choice="${feel}"]`) as HTMLElement).click(), feel); await play(`real ${feel}`, page, real);
  }
  if (out) await page.screenshot({ path: `${out}/in-app.png` });
  report.asked = [...new Set(asked)];
  await context.close();
  return report;
}
