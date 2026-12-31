// Temporary: plays each version of the sidebar button in one run, in mixed order. It leaves before the merge.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const R = import.meta.dirname + '/..', OUT = process.env.TRYOUT_OUT!, ROUNDS = Number(process.env.TRYOUT_ROUNDS ?? 5);
mkdirSync(OUT, { recursive: true });
const { chromium } = createRequire(`${R}/tests/e2e/package.json`)('@playwright/test');
const { home } = await import('./home.ts');
const { stopServer } = await import(`${R}/tests/e2e/support/server.ts`);
const FEELS = ['now', 'once', 'key', 'pull'];
const { server, managers } = await home();
const browser = await chromium.launch();
const open = async (video?: string) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(video ? { recordVideo: { dir: video, size: { width: 1440, height: 900 } } } : {}) });
  await context.addInitScript(() => localStorage.setItem('panels.rail-focus', '2'));
  const page = await context.newPage(); page.setDefaultTimeout(10_000);
  await page.goto(`${server.base}/#/workspace/manager/${managers[0]}`);
  await page.waitForSelector('[data-manager-view]'); await page.waitForTimeout(2500);
  await page.locator('.page-frame button:enabled', { hasText: 'Open' }).last().click();
  await page.getByText('Part 8.6').last().waitFor(); await page.waitForTimeout(1000);
  const box = (await page.locator('[data-stage-sidebar-button]').boundingBox())!;
  return { context, page, over: () => page.mouse.move(box.x + 16, box.y + 16) };
};
const median = (n: number[]) => [...n].sort((a, b) => a - b)[Math.floor(n.length / 2)];
const range = (n: number[]) => `${median(n)} (${Math.min(...n)} to ${Math.max(...n)})`;
try {
  const { context, page, over } = await open();
  const facts = await page.evaluate(() => ({ elements: document.querySelectorAll('*').length, managers: document.querySelectorAll('.manager-card').length, crews: document.querySelectorAll('.crew-stage').length, texts: document.querySelectorAll('.page-frame p').length }));
  console.log(JSON.stringify(facts));
  await page.evaluate(() => {
    const w = window as any, q = (s: string) => document.querySelector(s) as HTMLElement;
    w.rec = () => { const rows: any[] = [], marks: any = {}; let on = true;
      for (const t of ['pointerdown', 'pointerup', 'keydown']) addEventListener(t, () => { marks[t] ??= performance.now(); }, { capture: true, once: true });
      const f = (t: number) => { if (!on) return; rows.push([t, q('.page-frame').getBoundingClientRect().left, q('[data-stage-top-card]').getBoundingClientRect().right]); requestAnimationFrame(f); }; requestAnimationFrame(f);
      w.stop = () => { on = false; return { rows, marks }; }; };
  });
  const samples: any[] = [];
  const sample = async (feel: string, round: number, way: string, by: string) => {
    await page.evaluate(() => (window as any).rec()); await page.waitForTimeout(80);
    if (by === 'mouse') { await page.mouse.down(); await page.waitForTimeout(90); await page.mouse.up(); } else await page.keyboard.press(process.platform === 'darwin' ? 'Meta+b' : 'Control+b');
    await page.waitForTimeout(450);
    const { rows, marks } = await page.evaluate(() => (window as any).stop());
    const moved = rows.flatMap((r: number[], i: number) => i && Math.abs(r[1] - rows[i - 1][1]) > 0.2 ? [i] : []);
    if (!moved.length) throw new Error(`${feel} ${way} ${by}: the page did not move`);
    const down = marks.pointerdown ?? marks.keydown, up = marks.pointerup ?? marks.keydown;
    // For Pull, the page moves twice: under the finger, and after the release.
    const after = moved.filter((i: number) => rows[i][0] > (feel === 'once' ? down : up));
    const gaps = after.map((i: number) => rows[i][0] - rows[i - 1][0]);
    samples.push({ feel, round, way, by, press: Math.round(rows[moved[0]][0] - down), release: Math.round(rows[after[0]][0] - (feel === 'once' ? down : up)),
      step: Math.round(Math.abs(rows[after[0]][1] - rows[after[0] - 1][1])), still: Math.round(gaps[0]), late: gaps.filter((g: number) => g > 25).length, longest: Math.round(Math.max(...gaps)),
      end: Math.round(rows[after.at(-1)!][0] - up), apart: Math.round(Math.max(...after.map((i: number) => rows[i][1] > 62 ? Math.abs(rows[i][1] - rows[i][2] - 8) : 0))) });
  };
  for (let round = 1; round <= ROUNDS; round++) {
    const order = FEELS.map((feel) => ({ feel, at: Math.random() })).sort((a, b) => a.at - b.at).map((x) => x.feel);
    console.log('round', round, order.join(' '));
    for (const feel of order) {
      await page.locator(`[data-feel-choice="${feel}"]`).click(); await over(); await page.waitForTimeout(250);
      for (const by of ['mouse', 'mouse', 'keys']) for (const way of ['hide', 'show']) await sample(feel, round, way, by);
    }
  }
  await context.close();
  const lines = ['| Version | By | Press to first move, ms | Release to first move, ms | First step, px | Longest frame, ms | Late frames in all | Card apart from page, px | n |', '|---|---|---|---|---|---|---|---|---|'];
  for (const by of ['mouse', 'keys']) for (const feel of FEELS) { const s = samples.filter((x) => x.feel === feel && x.by === by), of = (k: string) => range(s.map((x) => x[k])); lines.push(`| ${feel} | ${by} | ${of('press')} | ${of('release')} | ${of('step')} | ${of('longest')} | ${s.reduce((n, x) => n + x.late, 0)} | ${of('apart')} | ${s.length} |`); }
  writeFileSync(`${OUT}/frames.json`, JSON.stringify({ facts, samples })); writeFileSync(`${OUT}/frames.md`, lines.join('\n') + '\n'); console.log(lines.join('\n'));
  await Promise.all([0].map(async () => { for (const feel of FEELS) {
    const film = await open(`${OUT}/film`); await film.page.locator(`[data-feel-choice="${feel}"]`).click(); await film.over(); await film.page.waitForTimeout(500);
    for (let i = 0; i < 4; i++) { await film.page.mouse.down(); await film.page.waitForTimeout(160); await film.page.mouse.up(); await film.page.waitForTimeout(700); }
    const made = film.page.video()!; await film.context.close(); await made.saveAs(`${OUT}/${feel}.webm`); await made.delete();
  } }));
} finally { await browser.close(); await stopServer(server); }
process.exit(0);
