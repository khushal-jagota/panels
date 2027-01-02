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
          'Content-Security-Policy':
            "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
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
