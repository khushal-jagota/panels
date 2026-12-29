/** A picture from another site loads by itself, and its address can carry something out. While an
 *  agent program asks first, a text shows it as a link that a person presses. */
import { createSubscriber } from "svelte/reactivity";
import { regularStaffOrigin } from "../appPreview";

/** Null until the home answers. Then the place of the picture stays empty. */
let asksFirst: boolean | null = null;
let changed = () => {};
const subscribe = createSubscriber((update) => { changed = update; return () => { changed = () => {}; }; });
/** Null until the home answers. */
export function programAsksFirst(): boolean | null {
  subscribe();
  return asksFirst;
}
/** Whether this picture stays in its text, where a link stands in its place. */
export const staysInText = (address: string): boolean => programAsksFirst() !== false && isOutside(address);
const empty = new Set<HTMLElement>();

function isOutside(address: string): boolean {
  try {
    const { protocol, origin } = new URL(address, location.href);
    return /^https?:$/.test(protocol) && ![location.origin, regularStaffOrigin()].includes(origin);
  } catch { return false; }
}
function link(address: string, words: string, inLink: boolean): HTMLElement {
  const one = document.createElement(inLink ? "span" : "a");
  one.dataset.outsidePicture = address;
  one.textContent = words || address;
  if (one instanceof HTMLAnchorElement) Object.assign(one, { href: address, target: "_blank", rel: "noopener noreferrer" });
  return one;
}
function picture(address: string, words: string): HTMLElement {
  const one = Object.assign(document.createElement("img"), { loading: "lazy", decoding: "async", alt: words === address ? "" : words });
  one.src = address;
  return one;
}
/** The title and the place in the text go along. */
function replace(old: HTMLElement, next: HTMLElement): void {
  for (const { name, value } of old.attributes)
    if (name === "title" || name.startsWith("data-markdown-")) next.setAttribute(name, value);
  old.replaceWith(next);
}
/** What stands in place of this picture, or null when the picture can load. */
export function insteadOfPicture(address: string, words: string, inLink: boolean): HTMLElement | null {
  if (asksFirst === false || !isOutside(address)) return null;
  if (asksFirst) return link(address, words, inLink);
  const place = document.createElement("span");
  Object.assign(place.dataset, { outsidePicture: address, words });
  empty.add(place);
  return place;
}
export function picturesAskFirst(asks: boolean): void {
  asksFirst = asks;
  for (const place of empty) {
    const { outsidePicture: address = "", words = "" } = place.dataset;
    replace(place, asks ? link(address, words, place.closest("a") !== null) : picture(address, words));
  }
  empty.clear();
  changed();
  if (asks) return;
  for (const one of document.querySelectorAll<HTMLElement>("[data-outside-picture]"))
    replace(one, picture(one.dataset.outsidePicture!, one.textContent!));
}
