/** HTML that an agent writes in a chat message. The rules that find it are those of a proposal. */
import { image_line, map_content, page_name } from "../../../../server/tickets/logic/proposal_parts/content.ts";
import type { SendOwner } from "../conversation/ownerSend";

/** Straight from the text, or behind the address of an HTML file. */
export type ChatPage = { name: string } & ({ html: string } | { address: string });

/** Hands back who gets the answers of a page in this chat, or null when nobody can answer here. */
export const chatAnswersOwner = Symbol("chat answers owner");
export type ChatAnswersOwner = () => SendOwner | null;

const WRITTEN = "panels-written-page:";
/** The text with an image line in the place of each piece of HTML, and the pieces. */
export function takeWrittenPages(text: string): { text: string; pages: string[] } {
  const pages: string[] = [];
  if (!/<[a-z!]/i.test(text)) return { text, pages };
  return {
    text: map_content(text, {
      html: (html) => image_line(page_name(html), `${WRITTEN}${pages.push(html) - 1}`),
      file: () => null,
    }),
    pages,
  };
}
export function writtenPage(address: string, name: string, pages: readonly string[]): ChatPage | null {
  const html = address.startsWith(WRITTEN) ? pages[Number(address.slice(WRITTEN.length))] : undefined;
  return html === undefined ? null : { name, html };
}

/** "press": one question with buttons, which sends at a press. "form": it needs a Send button. */
export function answersKind(html: string): "press" | "form" | null {
  if (!html.includes("data-answers")) return null;
  const controls = [...new DOMParser().parseFromString(html, "text/html").querySelectorAll<HTMLFormElement>("form[data-answers]")]
    .flatMap((form) => [...form.elements]).filter((one) => one.getAttribute("name"));
  if (!controls.length) return null;
  return controls.every((one) => one.tagName === "BUTTON") && new Set(controls.map((one) => one.getAttribute("name"))).size === 1
    ? "press" : "form";
}
