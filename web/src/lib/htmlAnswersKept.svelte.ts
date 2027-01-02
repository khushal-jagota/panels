import { frameSays, frameWord } from "./proposalCard/frameWords";
import { SvelteMap } from "svelte/reactivity";
import script from "../../../assets/htmlAnswers.js?raw";
import type { PendingTicketProposal } from "./types";
import { READ_MS } from "./seenAnswers";
import { watchFrameDocuments } from "./framePage";
import { answersChanged, answersText, goingAnswers, readAnswersMessage, submittedFields, type AnswerFields, type GoingAnswers, type PageAnswers } from "./htmlAnswers";

type Pages = Record<string, PageAnswers>;
const PREFIX = "panels:html-answers:";
const shown = new SvelteMap<string, Pages>();

/** The page of an agent that asks first changed its answers, so the person gets time to read them. */
const waiting = new SvelteMap<string, ReturnType<typeof setTimeout>>();
export function waitToRead(scope: string): void {
  clearTimeout(waiting.get(scope));
  waiting.set(scope, setTimeout(() => waiting.delete(scope), READ_MS));
}

/** The answers in all HTML of one proposal. They go with its decision. */
export const proposalAnswers = (ticketId: string, proposal: Pick<PendingTicketProposal, "field" | "created_at">): string =>
  `proposal:${ticketId}:${proposal.field}:${proposal.created_at}`;

function pagesOf(scope: string): Pages {
  const pages = shown.get(scope);
  if (pages) return pages;
  try { return JSON.parse(localStorage.getItem(PREFIX + scope) ?? "{}") as Pages; } catch { return {}; }
}
function keep(scope: string, pages: Pages): void {
  shown.set(scope, pages);
  try {
    if (Object.values(pages).some((page) => answersChanged(page) || (page.to && answersText([page])))) localStorage.setItem(PREFIX + scope, JSON.stringify(pages));
    else localStorage.removeItem(PREFIX + scope);
  } catch { /* The answers stay in this tab. */ }
}
/** The pages of each scope in the order of the screen. They load in any order. */
const places = new SvelteMap<string, string[]>();
export function placeAnswers(scope: string, page: string): void {
  const before = places.get(scope) ?? [];
  if (!before.includes(page)) places.set(scope, [...before, page]);
}
function inPlace(scope: string, pages: Pages): PageAnswers[] {
  const order = places.get(scope) ?? [];
  const at = (key: string) => { const place = order.indexOf(key.replace(/#\d+$/, "")); return place < 0 ? order.length : place; };
  const part = (key: string) => Number(/#(\d+)$/.exec(key)?.[1] ?? 0);
  return Object.entries(pages).sort(([a], [b]) => at(a) - at(b) || (at(a) < order.length ? part(a) - part(b) : 0)).map(([, page]) => page);
}
export function forgetAnswers(scope: string): void {
  shown.delete(scope);
  try { localStorage.removeItem(PREFIX + scope); } catch { /* Nothing was kept. */ }
}

export const pageAnswers = (scope: string, page: string): PageAnswers | undefined => pagesOf(scope)[page];
/** A message that was still on its way is now saved, so its pages start again under another scope. */
export function moveAnswers(from: string, to: string, page: string): void {
  const { [page]: moved, ...rest } = pagesOf(from);
  if (!moved) return;
  keep(from, rest);
  keep(to, { ...pagesOf(to), [page]: moved });
}

/** What goes to the agent from one proposal, or from one page of it. */
export function answersIn(scope: string, page?: string): { text: string; going: GoingAnswers[]; count: number; changed: boolean; waits: boolean; sent?: string } {
  const all = pagesOf(scope);
  const pages = page === undefined ? inPlace(scope, all) : all[page] ? [all[page]] : [];
  const going = pages.map(goingAnswers).filter(({ answers }) => answers.length);
  return { text: answersText(pages), going, count: going.reduce((sum, { answers }) => sum + answers.length, 0), changed: pages.some(answersChanged), waits: waiting.has(scope), sent: pages[0]?.sent };
}
/** A person can close the page, or restart the app, before they send its answers. */
export function linkAnswers(scope: string, page: string, to: NonNullable<PageAnswers["to"]>): void {
  const pages = pagesOf(scope);
  if (pages[page]) keep(scope, { ...pages, [page]: { ...pages[page], to } });
}
export function linkedAnswers(conversationId: string): { scope: string; page: string; sequence?: number }[] {
  const scopes = new Set(shown.keys());
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) scopes.add(key.slice(PREFIX.length));
  } catch { /* Only this tab has answers. */ }
  return [...scopes].flatMap((scope) => Object.entries(pagesOf(scope)).flatMap(([page, { to }]) =>
    to?.conversationId === conversationId ? [{ scope, page, sequence: to.sequence }] : []));
}
export function answersSent(scope: string, page: string, sent: string): void {
  const pages = pagesOf(scope);
  if (pages[page]) keep(scope, { ...pages, [page]: { ...pages[page], sent } });
}

/** Take one message of a page. False when it is about something else. A closed page is of an agent that asks first. */
export function hearAnswers(scope: string, page: string, name: string, data: unknown, reply: (message: object) => void, closed = false): boolean {
  const message = readAnswersMessage(data);
  if (!message) return false;
  const { first, part, title, fields, initial, form, hidden } = message;
  const key = part === undefined ? page : `${page}#${part}`;
  const pages = pagesOf(scope);
  // The agent can write the same file again with other questions. Then the old answers go.
  const before = pages[key]?.form === form ? pages[key] : undefined;
  const kept: AnswerFields | null = first && before ? submittedFields(before) : null;
  const sent = first || JSON.stringify(before?.fields) === JSON.stringify(fields) ? before?.sent : undefined;
  keep(scope, { ...pages, [key]: { title: title.trim() || name, fields: kept ?? fields, initial, form, hidden, sent, to: pages[key]?.to } });
  if (closed && answersText(Object.values(pages)) !== answersIn(scope).text) waitToRead(scope);
  if (first) reply(frameSays("fill", { fields: kept, part }));
  return true;
}

/** Ask each page that a frame of the file viewer shows. A sealed page brings the script itself.
 *  `at` hears which page has a form that wants answers. While the scope is empty, the page waits
 *  for `placed`. */
export function watchFileAnswers(frame: HTMLIFrameElement, scope: () => string, at: (page: string | null) => void): { stop: () => void; placed: () => void } {
  let page = "";
  let name = "";
  let early: unknown = null;
  let closed = false;
  const stop = watchFrameDocuments(frame, () => {
    const inside = frame.contentDocument;
    const address = new URL(inside ? inside.URL : frame.src, location.href);
    if (address.pathname !== page) at(null);
    early = null;
    page = address.pathname;
    name = decodeURIComponent(page.split("/").at(-1) ?? "");
    if (!inside?.head || address.protocol === "about:" || inside.contentType !== "text/html") return;
    const run = inside.createElement("script");
    run.textContent = script;
    inside.head.append(run);
    run.remove();
  });
  function hear({ source, data }: MessageEvent): void {
    if (source !== frame.contentWindow) return;
    if (frameWord(data) === "closed") closed = true;
    if (!page) return;
    if (!scope()) early = data;
    else take(data);
  }
  function take(data: unknown): void {
    if (hearAnswers(scope(), page, name, data, (message) => frame.contentWindow?.postMessage(message, "*"), closed)) at(page);
  }
  addEventListener("message", hear);
  return {
    stop() { stop(); removeEventListener("message", hear); },
    placed() {
      const data = early;
      early = null;
      if (data && scope()) take(data);
    }
  };
}
