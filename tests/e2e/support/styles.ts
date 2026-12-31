import { expect, type Page } from '@playwright/test';

/**
 * The most elements that one step of the browser restyled while `act` ran. A count, not a time, so a
 * busy machine gives the same answer. A rule that reaches too far gives a hundred or more.
 */
export async function mostRestyled(page: Page, act: () => Promise<unknown>): Promise<number> {
  const session = await page.context().newCDPSession(page);
  const restyled: number[] = [];
  session.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value as unknown as { name: string; args: { elementCount?: number } }[])
      if (event.name === 'UpdateLayoutTree') restyled.push(event.args.elementCount ?? 0);
  });
  await session.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } });
  await act();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const complete = new Promise<void>((resolve) => session.once('Tracing.tracingComplete', () => resolve()));
  await session.send('Tracing.end');
  await complete;
  await session.detach();
  expect(restyled.length).toBeGreaterThan(0);
  return Math.max(...restyled);
}
