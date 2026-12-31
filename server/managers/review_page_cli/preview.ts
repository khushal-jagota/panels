/** Pictures of a final page of Review before it is saved, with the cards that wait now. */
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, send } from '../../cli/http.ts';
import { packed_page } from '../../cli/page_files.ts';
import { open_web_preview, PREVIEW_ORIGIN } from '../../cli/web_preview.ts';
import { answer_live, Reads, serve } from '../page_cli/preview.ts';
import { missing_files, REVIEW_PAGE_ROUTE } from './index.ts';

const PICTURES = [
  { name: 'light', width: 1440, height: 900, theme: 'light', empty: false },
  { name: 'dark', width: 1440, height: 900, theme: 'dark', empty: false },
  { name: 'small', width: 1100, height: 700, theme: 'light', empty: false },
  { name: 'large', width: 1920, height: 1080, theme: 'dark', empty: false },
  { name: 'nothing-waits', width: 1440, height: 900, theme: 'light', empty: true },
] as const;
const READINGS_ROUTE = `${REVIEW_PAGE_ROUTE}/readings`;
const QUEUE_ROUTE = '/api/review/queue';
const WAIT_MS = 15_000;

export async function run_review_page_preview(
  invocation: Invocation,
  page: Record<string, unknown>,
): Promise<CommandResult> {
  const missing = new Set<string>();
  const file = String(page.file);
  const packed = await packed_page(invocation, { kind: 'chief', id: 'chief' }, file, missing);
  if (!packed) fail_validation(invocation, `${file}: there is no such file`);
  // The charts as a save keeps them. The home refuses a wrong one here, before a picture.
  const charts = page.charts
    ? ((await send(invocation, 'POST', READINGS_ROUTE, { json_body: { charts: page.charts } }))
        .charts as { id: string }[])
    : [];
  const candidate = {
    page: {
      message_to: ['chief'],
      ...page,
      charts,
      file: `data:text/html,${encodeURIComponent(packed.html)}`,
    },
  };
  const preview = await open_web_preview(invocation);
  const files: string[] = [];
  const notes: string[] = [];
  try {
    await Promise.all(
      PICTURES.map(async ({ name, width, height, theme, empty }) => {
        const context = await preview.browser.newContext({
          viewport: { width, height },
          serviceWorkers: 'block',
          colorScheme: theme,
        });
        const reads = new Reads(invocation);
        await context.route('**/*', (route) => serve(invocation, preview, reads, route));
        await context.route('**/api/resource-body?*', async (route) => {
          const { pathname, search, searchParams } = new URL(route.request().url());
          const key = searchParams.get('key');
          if (key === REVIEW_PAGE_ROUTE)
            return route.fulfill({
              json: { key, epoch: 'preview', revision: 'preview', body: candidate },
            });
          if (key?.startsWith(`${READINGS_ROUTE}?`)) {
            const asked = Object.fromEntries(new URL(key, PREVIEW_ORIGIN).searchParams);
            const answer = await reads.read('POST', READINGS_ROUTE, { charts, ...asked });
            if ('failure' in answer) return route.abort();
            const { readings } = answer.value as { readings: object };
            return route.fulfill({
              json: { key, epoch: 'preview', revision: 'preview', body: readings },
            });
          }
          if (!empty || key !== QUEUE_ROUTE) return route.fallback();
          const answer = await reads.get(pathname + search);
          if ('failure' in answer) return route.abort();
          const queue = answer.value as { body: object };
          return route.fulfill({ json: { ...queue, body: { ...queue.body, entries: [] } } });
        });
        await context.routeWebSocket(/\/api\/live/, (socket) => answer_live(reads, socket));
        const shown = await context.newPage();
        await shown.goto(`${PREVIEW_ORIGIN}/#/review`);
        const state = await shown
          .waitForSelector('[data-review-page-state]:not([data-review-page-state="loading"])', {
            state: 'attached',
            timeout: WAIT_MS,
          })
          .then((found) => found.getAttribute('data-review-page-state'))
          .catch(() => 'did not show');
        await reads.settled(shown);
        const path = join(preview.out, `review-page-${name}.png`);
        await shown.screenshot({ path });
        files.push(path);
        if (state !== 'shown') notes.push(`${name}: ${state}`);
        const failure = reads.failed.get(READINGS_ROUTE);
        if (failure) notes.push(`${name}: the numbers of the charts did not load: ${failure}`);
        if (name === 'light') notes.push(...(await unmatched_charts(shown, charts)));
      }),
    );
  } finally {
    await preview.browser.close();
  }
  files.sort();
  return {
    ...emit({ files, notes }, invocation.values.as_json, [...files, ...notes].join('\n')),
    stderr: missing.size ? missing_files([...missing]) : '',
  };
}

/** A chart and its place find each other by the id, so a wrong one shows nothing. */
async function unmatched_charts(page: Page, charts: readonly { id: string }[]): Promise<string[]> {
  const frame = await (await page.$('[data-review-page-state] iframe'))?.contentFrame();
  if (!frame) return [];
  const places = await frame.$$eval(
    '[data-regular-staff="chart"],[data-regular-staff="figure"],[data-panels="chart"],[data-panels="figure"]',
    (found) => found.map((place) => place.getAttribute('data-chart') ?? ''),
  );
  const ids = charts.map(({ id }) => id);
  return [
    ...ids.filter((id) => !places.includes(id)).map((id) => `chart ${id} has no place in the HTML`),
    ...places
      .filter((id, at) => !ids.includes(id) || places.indexOf(id) !== at)
      .map((id) => `the place of ${id || 'a chart without data-chart'} has no chart of its own`),
  ];
}
