/**
 * The page of an agent that asks first. It has no login, loads nothing from another place and stays
 * where it is. The home names each picture and film that it can load.
 */
import type { Films } from '../film_copies.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestOrigin } from '../../core/http/origin.ts';
import { PLAIN_LOOK } from '../sealed_page.ts';
import { runs_closed_scripts } from '../../shared/closedPages.ts';
import { ABOUT_LEFT_OUT, ABOUT_SCRIPTS, ABOUT_SCRIPTS_ON_IPHONE } from './configuration.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const AROUND = read('./around.js');
const WITHOUT_SCRIPTS = read('./without_scripts.js');
/** Our scripts in the frame, before the HTML of the writer. */
const OURS = [
  './says_left_out.js',
  './stays_here.js',
  '../../../web/src/lib/proposalCard/insideFrame.js',
  '../../../assets/htmlStaysStill.js',
  '../../../assets/htmlAnswers.js',
]
  .map(read)
  .join('\n');
/** The web app sends this one along with the final page of Review. */
const REVIEW_PAGE = read('../../../web/src/lib/reviewPage/insidePage.js');

const POLICY =
  "sandbox allow-scripts allow-forms; default-src data: blob:; style-src 'unsafe-inline' data: blob:; " +
  "frame-src 'none'; object-src 'none'; form-action 'none'; script-src ";
const ALL_SCRIPTS = "'unsafe-inline' 'unsafe-eval' data: blob:";
const OUR_SCRIPTS = [AROUND, OURS, WITHOUT_SCRIPTS, REVIEW_PAGE]
  .map((script) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`)
  .join(' ');

/** Neither a copy in the browser nor its next question can bring back the open answer. */
export function close_answer(request: FastifyRequest, reply: FastifyReply): void {
  delete request.headers['if-none-match'];
  delete request.headers['if-modified-since'];
  reply
    .header('connection-allowlist', '()')
    .header('x-dns-prefetch-control', 'off')
    .header('x-content-type-options', 'nosniff');
}

export interface ClosedPage {
  readonly html: string;
  readonly films?: Films;
  /** The page names a file that it does not hold. */
  readonly misses: boolean;
}
/** Without a page, the app gives the HTML in a message: a card knows its own look. */
export function send_closed_page(
  request: FastifyRequest,
  reply: FastifyReply,
  page: ClosedPage | null,
  films: string[] = [],
) {
  const runs = runs_closed_scripts(request.headers['user-agent'] ?? '');
  close_answer(request, reply);
  const videos = films.filter((url) => url.includes('/page-films/'));
  const images = films.filter((url) => url.includes('/page-pictures/'));
  const media =
    (videos.length ? '; media-src data: blob: ' + videos.join(' ') : '') +
    (images.length ? '; img-src data: blob: ' + images.join(' ') : '');
  if (films.length)
    reply.header(
      'connection-allowlist',
      '(' + films.map((url) => JSON.stringify(url + '?')).join(' ') + ')',
    );
  reply
    .header('cache-control', 'no-store')
    .header('vary', 'user-agent')
    .header('content-security-policy', POLICY + (runs ? ALL_SCRIPTS : OUR_SCRIPTS) + media)
    .type('text/html; charset=utf-8');
  const title = /<title[^>]*>([^<]*)/i.exec(page?.html ?? '')?.[1];
  const attributes = [
    runs && 'data-runs',
    page?.misses && 'data-misses',
    `data-left-out="${ABOUT_LEFT_OUT}"`,
    `data-run="${/iPhone|iPad/.test(request.headers['user-agent'] ?? '') ? ABOUT_SCRIPTS_ON_IPHONE : ABOUT_SCRIPTS}"`,
    `data-home="${in_attribute(requestOrigin(request))}"`,
  ].filter(Boolean);
  return reply.send(
    `<!doctype html><html ${attributes.join(' ')}><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
      (title ? `<title>${title}</title>` : '') +
      `<style>html{color-scheme:light dark}html,body{margin:0;height:100%}body{display:flex;flex-direction:column}` +
      `p{flex:none;margin:0;padding:8px 12px;font:13px/18px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;color:GrayText}` +
      `iframe{flex:1;min-height:0;display:block;border:0;width:100%}</style>` +
      `<p hidden role="note"></p>` +
      `<iframe sandbox="allow-scripts allow-forms"${page ? ` data-html="${in_attribute(page.html)}"` : ''}></iframe>` +
      Object.entries({ ours: OURS, 'without-scripts': WITHOUT_SCRIPTS, look: PLAIN_LOOK })
        .map(([id, text]) => `<script type="text/plain" id="${id}">${text}</script>`)
        .join('') +
      `<script>${AROUND}</script>`,
  );
}
const in_attribute = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
