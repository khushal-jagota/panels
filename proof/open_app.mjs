import { createRequire } from 'node:module';
const { chromium } = createRequire(process.cwd() + '/x.js')('playwright'); const [evidence, name] = process.argv.slice(2);
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333'); const pages = () => browser.contexts().flatMap((c) => c.pages());
const show = async (step) => { for (const [i, p] of pages().entries()) { console.log(step, p.url(), JSON.stringify((await p.locator('body').innerText().catch(() => '')).slice(0, 500))); await p.screenshot({ path: `${evidence}/app-${name}-${step}-${i}.png`, timeout: 8000 }).catch((e) => console.log(String(e).slice(0, 100))); } };
await show('start');
for (const [step, label] of [/^set up$/i, /this mac/i, /^(open|continue|connect to it)/i].entries()) { let pressed = null;
  for (const p of pages()) for (const b of await p.locator('button').all()) { const text = (await b.innerText().catch(() => '')).trim(); if (pressed === null && label.test(text)) { pressed = text; await b.click({ timeout: 4000 }).catch((e) => console.log(String(e).slice(0, 200))); } }
  console.log('pressed', JSON.stringify(pressed)); if (pressed === null) break; await new Promise((r) => setTimeout(r, 7000)); await show('step' + (step + 1)); }
process.exit(0);
