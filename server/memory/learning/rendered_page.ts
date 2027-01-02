import { LOCAL_SCRIPT_SOURCES } from '../../shared/closedPages.ts';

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
          'Content-Security-Policy': `sandbox allow-scripts; default-src 'none'; script-src ${LOCAL_SCRIPT_SOURCES}; connect-src data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; base-uri 'none'; form-action 'none'`,
        },
        body: html,
      });
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    return await page.locator('html').innerHTML();
  } finally {
    await browser.close();
  }
}
