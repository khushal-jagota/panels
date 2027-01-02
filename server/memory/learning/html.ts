import { Parser } from 'htmlparser2';
import { clean_text } from '../secrets.ts';

export const html_path = (path: string) => /\.html?$/i.test(path);

/** Read text nodes even on homes without the optional preview browser. */
export function static_page(html: string, media?: (link: string) => void) {
  const words: string[] = [];
  let hidden = 0;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (
        hidden ||
        ['script', 'style', 'head', 'template', 'noscript'].includes(name) ||
        'hidden' in attrs ||
        /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.style ?? '')
      ) {
        hidden++;
        return;
      }
      for (const link of [attrs.src, attrs.href, attrs.poster]) if (link) media?.(link);
      if (name === 'img' && attrs.alt) words.push(attrs.alt);
      if (name === 'input' && attrs.placeholder) words.push(attrs.placeholder);
      if (name === 'br') words.push('\n');
    },
    onclosetag(name) {
      if (hidden) hidden--;
      else if (/^(p|div|li|section|h[1-6]|tr|td|th|article|button|label)$/.test(name))
        words.push('\n');
    },
    ontext(text) {
      if (!hidden) words.push(text);
    },
  });
  parser.end(html);
  return words
    .join('')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n[\s]*/g, '\n')
    .trim();
}

// The sandbox gives the document an opaque origin. Only the initial request gets a response.
async function rendered_page(html: string) {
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
    return await page.locator('body:visible').innerText();
  } finally {
    await browser.close();
  }
}

export async function page_words(html: string, media?: (link: string) => void) {
  const fallback = static_page(html, media);
  if (/<(?:script|style)\b/i.test(html)) {
    try {
      const rendered = await rendered_page(html);
      if (rendered.trim()) return clean_text(rendered.trim());
    } catch {
      // A broken script, a missing browser or a timeout must never send source to the filer.
    }
  }
  return clean_text(fallback);
}
