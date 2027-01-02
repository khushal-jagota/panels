/** Live HTML in a chat message of an agent. The rules that find it are in server/shared/message_pages.ts. */
import { page_file_id, type MessagePageKey } from "../../../../server/shared/message_pages.ts";
import { conversationFileHref } from "../conversation/wire";
import type { SendOwner } from "../conversation/ownerSend";
import { sentMessageLedgerFor } from "../conversation/sentMessages/ledger.svelte";
import { fetchJson } from "../api";
import type { AnswerFields } from "../htmlAnswers";
import { filedHtml } from "../proposalCard/filedHtml";

export type PageRead = { pending: Promise<string>; measured?: string };
/** Straight from the text, or from an HTML file. The home keeps a copy of both. */
export type ChatPage = { name: string; place: number; html?: string };

/** Hands back who gets the answers of a page in this chat, or null when nobody can answer here. */
export const chatAnswersOwner = Symbol("chat answers owner");
export type ChatAnswersOwner = () => SendOwner | null;

/** The saved message that holds the pages, or null for a message that is not from an agent. */
export const messagePages = Symbol("message pages");
export type MessagePages = {
  sequence: number;
  /** The pages that have a kept copy. An older message has none, so its links to HTML files stay links. */
  places: readonly number[];
  answered: (place: number) => boolean;
  preview?: (text: string) => void;
  review?: import("../review/work").ReviewMessageWork;
};
export type MessagePagesOf = () => MessagePages | null;

/** Named buttons choose an answer. A native submit control asks to review the page in the composer. */
export function answersKind(html: string): "press" | "form" | "review" | null {
  if (!html.includes("data-answers")) return null;
  const forms = [...new DOMParser().parseFromString(html, "text/html").querySelectorAll<HTMLFormElement>("form[data-answers]")];
  const elements = forms.flatMap((form) => [...form.elements]);
  const submits = elements.some(one => (one instanceof HTMLInputElement || (one instanceof HTMLButtonElement && !one.name))
    && one.type === "submit");
  if (submits) return "review";
  const controls = elements.filter((one) => one.getAttribute("name"));
  // A script can add the named fields after the first step.
  if (!controls.length) return forms.length ? "form" : null;
  return controls.every((one) => one.tagName === "BUTTON") && new Set(controls.map((one) => one.getAttribute("name"))).size === 1
    ? "press" : "form";
}

/** Such HTML names a file of its agent, which only the kept copy has. */
const NAMES_A_FILE = /(?:\s(?:src|srcset|href|xlink:href|poster|data)\s*=\s*["']?|url\(\s*["']?|@import\s+["'])(?!(?:[a-z][a-z0-9+.-]*:|\/\/|#|["'\s>)]))/i;
export const needsCopy = (html: string): boolean => NAMES_A_FILE.test(html);

/** The same HTML keeps its name when the message is complete, so its place keeps its height. */
export function pageName(html: string): string {
  let sum = 0;
  for (let at = 0; at < html.length; at += 1) sum = (Math.imul(sum, 31) + html.charCodeAt(at)) | 0;
  return `chat:${html.length}:${sum}`;
}

export const copyAddress = (conversationId: string, page: MessagePageKey): string => conversationFileHref(conversationId, page_file_id(page));
/** A file from another machine follows its message by some seconds. */
const COPY_WAITS_MS = [1000, 2000, 3000, 5000, 10_000, 15_000];
export async function readCopy(address: string, signal: AbortSignal, onSize?: (bytes: number) => void): Promise<string> {
  for (const wait of COPY_WAITS_MS) {
    try { return await filedHtml(address, onSize); } catch { /* It is not there yet. */ }
    await new Promise((resolve) => setTimeout(resolve, wait));
    signal.throwIfAborted();
  }
  return filedHtml(address, onSize);
}

const isSame = (one: MessagePageKey | undefined, page: MessagePageKey) => one?.sequence === page.sequence && one.place === page.place;
/** What this browser sent from the page, also while the home did not take it yet. */
export function sentFromHere(owner: SendOwner, conversationId: string, page: MessagePageKey): AnswerFields | null {
  for (const {request,fate} of sentMessageLedgerFor(owner).messages) {
    if (request?.conversation_id !== conversationId || fate.kind === "refused") continue;
    const match = request.answers_page ?? request.answers_pages?.find(item => isSame(item,page));
    if (match && isSame(match,page)) return match.fields;
  }
  return null;
}
export async function savedAnswers(conversationId: string, page: MessagePageKey): Promise<AnswerFields> {
  const { fields } = await fetchJson<{ fields: AnswerFields | null }>(
    `/api/conversation/conversations/${encodeURIComponent(conversationId)}/page-answers/${page_file_id(page)}`);
  return fields ?? [];
}
