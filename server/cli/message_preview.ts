import { join } from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { file_part_start } from '../files/contracts.ts';
import { message_pages } from '../shared/message_pages.ts';
import type { Invocation } from './contracts.ts';
import { fail_validation } from './http.ts';
import { PREVIEW_ORIGIN, open_web_preview } from './web_preview.ts';

// Chat has 16 px on each side. Review has 24 px. Include a 300 px
// stress case as well as the actual phone width.
const views = [
  { name: 'chat', width: 792, review: false, mobile: false },
  { name: 'review', width: 720, review: true, mobile: false },
  { name: 'phone', width: 390, review: false, mobile: true },
  { name: 'review-phone', width: 390, review: true, mobile: true },
  { name: 'narrow', width: 374, review: true, mobile: true },
];

async function try_page(page: Page, mobile: boolean, fields: string[], presses: string[]) {
  const frame = page.frameLocator('[data-chat-page] iframe');
  const limits = { timeout: 2000 };
  // Exercise the same touch targets as the phone.
  const press = (item: Locator) => (mobile ? item.tap(limits) : item.click(limits));
  for (const pair of fields) {
    const at = pair.indexOf('=');
    const name = pair.slice(0, at);
    const input = frame.locator('[name=' + JSON.stringify(name) + ']');
    const value = pair.slice(at + 1);
    const type = await input
      .first()
      .evaluate((el) => (el instanceof HTMLInputElement ? el.type : el.tagName), undefined, limits);
    if (type === 'SELECT') await input.selectOption(value, limits);
    else if (type === 'radio' || type === 'checkbox') {
      const option = frame.locator(
        'input[name=' + JSON.stringify(name) + '][value=' + JSON.stringify(value) + ']',
      );
      const label = option.locator('xpath=ancestor::label[1]');
      if (await label.count()) await press(label);
      else if (!(await option.isChecked(limits))) await press(option);
    } else await input.fill(value, limits);
  }
  for (const name of presses) {
    const button = frame.getByRole('button', { name, exact: true });
    const target = (await button.count()) ? button : frame.getByText(name, { exact: true });
    await press(target);
  }
  await page.waitForTimeout(350);
  return (await frame.locator('form[data-answers] :invalid').count()) ? 'A field is invalid.' : '';
}

/** The preview has no login. Serve only the built app and the supplied page, even after a press. */
export async function preview_message(inv: Invocation, source: string) {
  const { inline, fill = [], press = [] } = inv.values;
  const text = inline ? source : '![Page](/files/chief/artifacts/preview.html)';
  const pages = message_pages([text]);
  if (pages.length !== 1 || (inline && !('html' in pages[0]!)))
    fail_validation(inv, 'Give one HTML file, or one inline page with its message.');
  for (const pair of fill)
    if (pair.indexOf('=') < 1) fail_validation(inv, 'Use --fill NAME=VALUE.');
  const bytes = Buffer.from(inline && 'html' in pages[0]! ? pages[0].html : source);
  const preview = await open_web_preview(inv);
  const results: { file: string; pressed: string; answer: string }[] = [];
  let timer: NodeJS.Timeout | undefined;
  try {
    const draw = async () => {
      for (const { name, width, review, mobile } of views) {
        const context = await preview.browser.newContext({
          viewport: { width, height: mobile ? 844 : 800 },
          isMobile: mobile,
          hasTouch: mobile,
          serviceWorkers: 'block',
        });
        await context.routeWebSocket(/.*/, (socket) => void socket.close());
        await context.route('**/*', (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== PREVIEW_ORIGIN || route.request().method() !== 'GET')
            return route.abort();
          if (file_part_start(Object.fromEntries(url.searchParams)) !== undefined)
            return route.fulfill({
              json: { size: bytes.length, base64: bytes.toString('base64'), closed: false },
            });
          return preview.serve_app(route);
        });
        await context.addInitScript(
          (props) => {
            if (window === window.top) Object.assign(window, { regularStaffMessagePicture: props });
          },
          { text, review },
        );
        const page = await context.newPage();
        await page.goto(PREVIEW_ORIGIN);
        await page.waitForFunction(
          () =>
            document.querySelector('[data-chat-page] iframe') &&
            !document.querySelector('[data-html-loading], [data-markdown-rendering]'),
          null,
          { timeout: 8000 },
        );
        await page.waitForTimeout(600);
        const file = join(preview.out, name + '.png');
        // Capture the visible phone screen. A full-page capture in Chromium can
        // reset touch emulation and change button sizes before the test press.
        // Hiding the caret adds inline styles that opt plain fields out of their spacing.
        await page.screenshot({ path: file, fullPage: !mobile, caret: 'initial' });
        let pressed = '',
          answer = '';
        if (press.length || fill.length) {
          try {
            const issue = await try_page(page, mobile, fill, press);
            answer =
              issue ||
              (await page.locator('[data-message-picture]').getAttribute('data-answer')) ||
              'No answer reached the reply box.';
          } catch (error) {
            answer = 'Test stopped. ' + String(error).split('\n')[0];
          }
          pressed = join(preview.out, name + '-pressed.png');
          await page.screenshot({ path: pressed, fullPage: !mobile, caret: 'initial' });
        }
        results.push({ file, pressed, answer });
        await context.close();
      }
      return results;
    };
    return await Promise.race([
      draw(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Message preview timed out.')), 45000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await preview.browser.close();
  }
}
