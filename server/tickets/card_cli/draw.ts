/**
 * Draw one proposal card in a headless Chromium, with the card component of the web app.
 *
 * The page gets the card from this command and can read only the files that the card names. It
 * reaches no Regular Staff server. HTML loads files over https, as on the real card, without any sign-in.
 */
import { basename, join } from 'node:path';
import type { BrowserContext, Page, Route } from 'playwright-core';
import type { Invocation } from '../../cli/contracts.ts';
import { fail_validation } from '../../cli/http.ts';
import { open_web_preview, PREVIEW_ORIGIN, type WebPreview } from '../../cli/web_preview.ts';
import { file_part_start, type FilePart } from '../../files/contracts.ts';
import type { ProposalCard } from '../logic/proposal_parts/contracts.ts';

export interface DrawnFile {
  readonly bytes: Buffer;
  readonly media_type: string;
}
export interface CardToDraw {
  readonly title: string;
  readonly label: string;
  readonly card: ProposalCard;
}
/** A file that the card names, by its address. */
export type ReadCardFile = (address: string) => Promise<DrawnFile | null>;
type Theme = 'light' | 'dark';

const SIZES = [
  { name: 'web', width: 812, height: 900, scale: 1, mobile: false },
  { name: 'phone', width: 393, height: 852, scale: 1.5, mobile: true },
] as const;
/** The tallest image, so one runaway card cannot make a huge file. */
const MAX_HEIGHT = 6000;
/** HTML that never ends can stop the whole page, so this command keeps the time itself. */
const DRAW_LIMIT_MS = 45_000;

async function serve(preview: WebPreview, read: ReadCardFile, route: Route): Promise<void> {
  const url = new URL(route.request().url());
  if (url.origin !== PREVIEW_ORIGIN)
    return url.protocol === 'https:' && route.request().method() === 'GET'
      ? route.continue()
      : route.abort();
  if (!url.pathname.startsWith('/files/')) return preview.serve_app(route);
  const file = await read(url.pathname);
  if (!file) return route.fulfill({ status: 404, body: '' });
  const from = file_part_start(Object.fromEntries(url.searchParams));
  if (from === undefined)
    return route.fulfill({ status: 200, contentType: file.media_type, body: file.bytes });
  const part: FilePart = {
    size: file.bytes.length,
    base64: file.bytes.subarray(Number(from)).toString('base64'),
    version: '',
  };
  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(part),
  });
}

async function shoot(page: Page, file: string, measure_live_pages = false): Promise<number> {
  await page.goto(PREVIEW_ORIGIN);
  // The words are drawn. Each piece of HTML has said its height, or the card has removed it. Each picture is there.
  await page.waitForFunction(
    () =>
      document.querySelector('[data-proposal-card]') &&
      !document.querySelector('[data-markdown-rendering], [data-live-page] [data-html-loading]') &&
      [...document.querySelectorAll<HTMLElement>('.sp-frame')].every(
        (frame) => frame.style.height,
      ) &&
      [...document.images].every((image) => image.complete),
    null,
    { timeout: DRAW_LIMIT_MS },
  );
  await page.waitForTimeout(600);
  const height = () => page.evaluate(() => document.querySelector('#app')!.scrollHeight);
  const first_height = measure_live_pages ? null : await height();
  // An image cannot be pressed, so it shows tall HTML whole.
  for (const more of await page.locator('.sp-more').all()) await more.click();
  await page.waitForTimeout(100);
  const expanded_height = await height();
  await page.setViewportSize({
    width: page.viewportSize()!.width,
    height: Math.min(MAX_HEIGHT, Math.max(120, expanded_height)),
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: file });
  return first_height ?? expanded_height;
}

/** Returns the images, and how many phone screens the card takes. */
export async function draw_card(
  invocation: Invocation,
  drawn: CardToDraw,
  o: { read: ReadCardFile; themes: readonly Theme[]; name: string; measure_live_pages?: boolean },
): Promise<{ files: string[]; phone_screens: number }> {
  const preview = await open_web_preview(invocation);
  const files: string[] = [];
  let phone_screens = 0;
  let timer: NodeJS.Timeout | undefined;
  const draw = async () => {
    for (const size of SIZES)
      for (const theme of o.themes) {
        const context: BrowserContext = await preview.browser.newContext({
          viewport: { width: size.width, height: size.height },
          deviceScaleFactor: size.scale,
          isMobile: size.mobile,
          hasTouch: size.mobile,
          serviceWorkers: 'block',
          colorScheme: theme,
        });
        await context.route('**/*', (route) => serve(preview, o.read, route));
        await context.routeWebSocket(/.*/, (socket) => void socket.close());
        await context.addInitScript((card) => {
          if (window === window.top) Object.assign(window, { regularStaffCardPicture: card });
        }, drawn);
        const parts = [o.name, size.name, ...(o.themes.length > 1 ? [theme] : [])];
        const file = join(preview.out, basename(`${parts.join('-')}.png`));
        const height = await shoot(await context.newPage(), file, o.measure_live_pages);
        if (size.mobile) phone_screens = height / size.height;
        files.push(file);
        await context.close();
      }
    return true;
  };
  try {
    const limit = new Promise<false>((done) => {
      timer = setTimeout(done, DRAW_LIMIT_MS, false);
    });
    const work = draw();
    // The close below ends work that is late.
    work.catch(() => {});
    if (!(await Promise.race([work, limit])))
      fail_validation(
        invocation,
        'The HTML of this card did not answer, so there is no image. Look for a script that never ends.',
      );
  } finally {
    clearTimeout(timer);
    await preview.browser.close();
  }
  return { files, phone_screens: Math.round(phone_screens * 10) / 10 };
}
