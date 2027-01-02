import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
import { requestOrigin } from '../core/http/origin.ts';
/** It stands in the page itself. If it had to load and failed, the HTML could speak in its place. */
const INSIDE_FRAME = readFileSync(
  new URL('../../web/src/lib/proposalCard/insideFrame.js', import.meta.url),
  'utf8',
);
/**
 * HTML of an agent often has no look of its own, because a card gives it one. Alone it gets a
 * simple one, with the colour names that a card has. Every rule of the writer wins.
 */
export const PLAIN_LOOK =
  '<meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>@layer regular-staff{:root{color-scheme:light dark;' +
  frame_colors() +
  '}body{margin:20px;max-width:720px;font:15px/1.5 system-ui,sans-serif}table{border-collapse:collapse}th,td{padding:6px 12px 6px 0;text-align:left}}</style>';
/** The color names of a card, from the tokens of the app, for the scheme of the browser. */
function frame_colors(): string {
  const root = new URL('../../', import.meta.url);
  const names = JSON.parse(
    readFileSync(new URL('web/src/lib/proposalCard/frameNames.json', root), 'utf8'),
  ) as Record<string, string>;
  const css = readFileSync(new URL('assets/tokens.css', root), 'utf8').replace(
    /\/\*[^]*?\*\//g,
    '',
  );
  const tokens = (selector: string) =>
    [...css.matchAll(/^(:root[^{]*?) \{([^}]*)^\}/gm)]
      .filter(([, found]) => found === selector)
      .flatMap(([, , body]) => [...body!.matchAll(/(--[\w-]+):\s*([^;]+);/g)])
      .map(([, name, value]) => [name!, value!.trim()] as const);
  const dark = new Map(tokens(':root'));
  const light = new Map([...dark, ...tokens(':root[data-theme="light"]')]);
  const value_of = (theme: Map<string, string>, token: string): string =>
    theme.get(token)!.replace(/var\((--[\w-]+)\)/g, (_, name: string) => value_of(theme, name));
  return Object.entries(names)
    .map(
      ([name, token]) =>
        `--${name}:light-dark(${value_of(light, token)},${value_of(dark, token)});`,
    )
    .join('');
}
/**
 * HTML from an agent opens as a small page with a sealed frame in it. The page inside has no login
 * and cannot reach Regular Staff. It also cannot move the outer page, which passes on only messages about
 * answers, from the page inside to the app around it and back, and the channel on which our own
 * script says that a person pressed a link to a page of Regular Staff.
 */
export function send_sealed_page(
  reply: FastifyReply,
  html: Iterable<string> | AsyncIterable<string>,
  focusContent = false,
) {
  async function* page() {
    yield `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html{color-scheme:light dark}html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style><script>${PASS_ON}</script><iframe sandbox="allow-scripts allow-forms" srcdoc="`;
    const home = in_attribute(requestOrigin(reply.request));
    yield in_attribute(
      `<!doctype html><html data-regular-staff-file="${home}"><script>${INSIDE_FRAME}</script>${PLAIN_LOOK}<script src="/assets/htmlStaysStill.js"></script><script src="/assets/htmlAnswers.js"></script>`,
    );
    for await (const piece of html) yield in_attribute(piece);
    yield '"></iframe>';
    if (focusContent)
      yield '<script>addEventListener("message",e=>{if(e.source===parent&&e.data==="focus-story")document.querySelector("iframe").focus()})</script>';
  }
  return reply
    .header('cache-control', 'private, no-cache')
    .header('content-security-policy', 'sandbox allow-scripts allow-forms')
    .type('text/html; charset=utf-8')
    .send(Readable.from(page(), { objectMode: false }));
}
const PASS_ON =
  'addEventListener("message",({source,data,ports})=>{const inside=document.querySelector("iframe")?.contentWindow;' +
  'const {regularStaff,panels}=data??{};' +
  // Two different words count as none, because an older page around this one checks only the old name.
  'const about=regularStaff===undefined?panels:panels===undefined||panels===regularStaff?regularStaff:undefined;' +
  'if(source===inside){if(about==="answers")parent.postMessage(data,"*");' +
  'if(about==="start"&&ports[0])parent.postMessage({panels:"start",regularStaff:"start"},"*",[ports[0]])}' +
  'else if(source===parent&&about==="fill")inside?.postMessage(data,"*")})';
const in_attribute = (html: string) => html.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
