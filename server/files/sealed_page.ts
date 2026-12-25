import { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
/**
 * HTML of an agent often has no look of its own, because a card gives it one. Alone it gets a
 * simple one, with the colour names that a card has. Every rule of the writer wins.
 */
const PLAIN_LOOK =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>@layer panels{:root{color-scheme:light dark;--text:CanvasText;--strong:CanvasText;--quiet:GrayText;--line:color-mix(in srgb,CanvasText 14%,transparent);--fill:color-mix(in srgb,CanvasText 7%,transparent);--page:Canvas;--accent:CanvasText;--good:#2e9e5b;--bad:#d9493a;--series-1:#3b8fd4;--series-2:#d9822b;--series-3:#1f9e8f;--series-4:#8a63d2}body{margin:20px;max-width:720px;font:15px/1.5 system-ui,sans-serif}table{border-collapse:collapse}th,td{padding:6px 12px 6px 0;text-align:left}}</style>';
/**
 * HTML from an agent opens as a small page with a sealed frame in it. The page inside has no login
 * and cannot reach Panels. It also cannot move the outer page, which passes on only messages about
 * answers: from the page inside to the app around it, and back.
 */
export function send_sealed_page(
  reply: FastifyReply,
  html: Iterable<string> | AsyncIterable<string>,
) {
  async function* page() {
    yield `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html{color-scheme:light dark}html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style><script>${PASS_ON_ANSWERS}</script><iframe sandbox="allow-scripts allow-forms" srcdoc="`;
    yield in_attribute(
      PLAIN_LOOK +
        '<script src="/assets/htmlStaysStill.js"></script><script src="/assets/htmlAnswers.js"></script>',
    );
    for await (const piece of html) yield in_attribute(piece);
    yield '"></iframe>';
  }
  return reply
    .header('cache-control', 'private, no-cache')
    .header('content-security-policy', 'sandbox allow-scripts allow-forms')
    .type('text/html; charset=utf-8')
    .send(Readable.from(page(), { objectMode: false }));
}
const PASS_ON_ANSWERS =
  'addEventListener("message",({source,data})=>{const inside=document.querySelector("iframe")?.contentWindow;' +
  'if(source===inside){if(data?.panels==="answers")parent.postMessage(data,"*")}' +
  'else if(source===parent&&data?.panels==="fill")inside?.postMessage(data,"*")})';
const in_attribute = (html: string) => html.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
