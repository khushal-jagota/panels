/** A picture from another site loads by itself, and its address can carry something out. While an
 *  agent program asks first, a text shows it as a link that a person presses. */
import { panelsOrigin } from "../appPreview";

/** Null until the home answers. Then a link stands there, and becomes the picture if it may. */
let asksFirst: boolean | null = null;

function isOutside(address: string): boolean {
  try {
    const { protocol, origin } = new URL(address, location.href);
    return /^https?:$/.test(protocol) && ![location.origin, panelsOrigin()].includes(origin);
  } catch { return false; }
}
/** What stands in place of this picture, or null when the picture can load. */
export function linkForPicture(address: string, words: string, inLink: boolean): HTMLElement | null {
  if (asksFirst === false || !isOutside(address)) return null;
  const link = document.createElement(inLink ? "span" : "a");
  link.dataset.outsidePicture = address;
  link.textContent = words || address;
  if (link instanceof HTMLAnchorElement) Object.assign(link, { href: address, target: "_blank", rel: "noopener noreferrer" });
  return link;
}
export function picturesAskFirst(asks: boolean): void {
  asksFirst = asks;
  if (asks) return;
  for (const link of document.querySelectorAll<HTMLElement>("[data-outside-picture]")) {
    const address = link.dataset.outsidePicture!;
    const picture = Object.assign(document.createElement("img"), { loading: "lazy", decoding: "async" });
    picture.alt = link.textContent === address ? "" : link.textContent!;
    for (const { name, value } of link.attributes)
      if (name === "title" || name.startsWith("data-markdown-")) picture.setAttribute(name, value);
    picture.src = address;
    link.replaceWith(picture);
  }
}
