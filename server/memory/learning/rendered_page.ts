import { fileURLToPath } from 'node:url';
import { CLOSED_PAGE_POLICY, LOCAL_SCRIPT_SOURCES } from '../../shared/closedPages.ts';

export const shows_value = (type: string) =>
  !/^(hidden|password|checkbox|radio|file|image|range|color)$/i.test(type);

// The sandbox gives the document an opaque origin. Only the initial request gets a response.
export async function rendered_page(html: string) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({
    chromiumSandbox: true,
    args: [
      '--mute-audio',
      '--use-mock-keychain',
      '--password-store=basic',
      '--disable-background-networking',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ],
  });
  try {
    const page = await browser.newPage({
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    page.setDefaultTimeout(5000);
    await page.addInitScript({
      path: fileURLToPath(new URL('../../files/closed_page/says_left_out.js', import.meta.url)),
    });
    const url = 'https://proposal.invalid/';
    let served = false;
    await page.route('**/*', (route) => {
      if (served || route.request().url() !== url) return route.abort();
      served = true;
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: {
          'connection-allowlist': '()',
          'x-dns-prefetch-control': 'off',
          'Content-Security-Policy':
            CLOSED_PAGE_POLICY + LOCAL_SCRIPT_SOURCES + "; base-uri 'none'",
        },
        body: html,
      });
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    // Local frames can still be building their first screen when network activity stops.
    await Promise.allSettled(page.frames().map((frame) => frame.waitForLoadState('load')));
    await page
      .waitForFunction(
        () =>
          new Promise<boolean>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
          }),
      )
      .catch(() => undefined);
    // Chromium includes local frame documents and both open and closed shadow trees.
    const session = await page.context().newCDPSession(page);
    const { documents, strings } = await session.send('DOMSnapshot.captureSnapshot', {
      computedStyles: [],
    });
    const words: string[] = [];
    for (const { nodes } of documents) {
      const excluded = new Set<number>();
      const values = new Map<number, string>();
      for (const field of [nodes.inputValue, nodes.textValue])
        field?.index.forEach((index, i) => values.set(index, strings[field.value[i]!] ?? ''));
      for (const [index, id] of (nodes.nodeName ?? []).entries()) {
        const name = strings[id]!.toLowerCase();
        if (
          excluded.has(nodes.parentIndex![index]!) ||
          ['head', 'script', 'style', 'noscript'].includes(name)
        ) {
          excluded.add(index);
          continue;
        }
        // Chromium uses -1 for empty strings in the snapshot.
        if (name === '#text') words.push(strings[nodes.nodeValue![index]!] ?? '');
        if (name === 'textarea') {
          words.push(values.get(index) ?? '');
          excluded.add(index);
        }
        if (name === 'input' || name === 'img') {
          const attrs = nodes.attributes?.[index] ?? [];
          const attr = (key: string) => {
            for (let i = 0; i < attrs.length; i += 2)
              if (strings[attrs[i]!] === key) return strings[attrs[i + 1]!] ?? '';
            return '';
          };
          if (name === 'img') words.push(attr('alt'));
          else if (attrs.some((id, i) => i % 2 === 0 && strings[id] === 'hidden')) continue;
          else if (shows_value(attr('type'))) words.push(values.get(index) || attr('placeholder'));
        }
      }
    }
    return words.filter((word) => word.trim());
  } finally {
    await browser.close();
  }
}
