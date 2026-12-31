/** The HTML of an author's design, filled with the values of one card. It stands in a sealed
 *  frame, which can load nothing of Regular Staff, so all that it needs goes into it. */
import { flushSync, mount, unmount } from "svelte";
import cardCss from "../../components/proposalCard/card.css?raw";
import StillPart from "../../components/proposalCard/StillPart.svelte";
import { designPicture } from "./picturePreview";
import { appearance } from "../appearance.svelte";
import { fillDesign } from "./design";
import { runs_closed_scripts } from "../../../../server/shared/closedPages.ts";
import { filedHtml, isClosedPage, pageFilms } from "./filedHtml";
import { frameDocument, frameThemeCss } from "./frame";
import { cardPictures } from "./pictures";
import { cardValue, type CardValues, type ProposalCard, type ProposalPart } from "./layout";

function pages(parts: readonly ProposalPart[], values: CardValues): string[] {
  return parts.flatMap((part) => {
    const value = cardValue(values, part.id);
    if (value === undefined) return [];
    if (part.kind === "items") return (value as CardValues[]).flatMap((item) => pages(part.parts, item));
    return part.kind === "html" ? [(value as { address: string }).address] : [];
  });
}
async function readAll<T>(all: string[], read: (address: string) => Promise<T>): Promise<(address: string) => T> {
  const found = new Map(await Promise.all([...new Set(all)].map(async (address) => [address, await read(address)] as const)));
  return (address) => found.get(address)!;
}

/** The stricter access counts for a card with the HTML of more than one agent. */
export const isClosedDesign = ({ structure, values }: ProposalCard, design: string): boolean =>
  [design, ...pages(structure, values)].some(isClosedPage);

export async function designSource(card: ProposalCard, design: string, previews: Map<number, string>, signal: AbortSignal): Promise<string> {
  const { structure, values } = card;
  const items = cardPictures(structure, values);
  const files = new Map(items.map(item => [item.href, item]));
  const pictures = items.map(({ href }) => href);
  const [template, image, html] = await Promise.all([
    filedHtml(design),
    readAll(pictures, address => designPicture(files.get(address)!, signal)),
    readAll(pages(structure, values), filedHtml),
  ]);
  // Each saved page has its own media permissions. Use separate frames in the standard layout.
  if (pages(structure, values).some(address => pageFilms(address, html(address))))
    throw new Error("Show the media in each part of the standard card.");
  // A part is a frame with scripts of ours, and they do not run there. The standard look has the same parts.
  if (isClosedDesign(card, design) && pages(structure, values).length && !runs_closed_scripts(navigator.userAgent))
    throw new Error("The design of this proposal opens in the Mac app or in a new version of Chrome.");
  // Different originals can have identical small copies. Keep their viewer positions distinct.
  const picture = (address: string) => {
    const { data, preview } = image(address);
    return preview ? `${data}#${pictures.indexOf(address)}` : data;
  };
  const page = (address: string) => frameDocument(html(address), frameThemeCss(appearance.theme), "part");
  const context = { edited: card.edited_at !== null, still: { picture, page, size: (address: string) => image(address).size } };
  let filled = fillDesign(template, card, {
    picture,
    part(part, value) {
      const target = document.createElement("div");
      const drawn = mount(StillPart, { target, props: { part, value, context } });
      flushSync();
      const drawnHtml = target.innerHTML;
      void unmount(drawn);
      return drawnHtml;
    },
  });
  // The frame says which picture a person pressed (insideFrame.js).
  for (const address of new Set(pictures)) {
    const data = picture(address);
    const { preview } = image(address);
    const at = pictures.indexOf(address);
    const mark = `data-regular-staff-picture="${at}"` + (preview ? " data-regular-staff-preview" : "");
    for (const quote of ['"', "'"]) filled = filled.replaceAll(`src=${quote}${data}${quote}`, (source) => {
      if (preview) previews.set(at, address);
      return `${mark} ${source}`;
    });
  }
  return `<style>${cardCss}</style>${filled}`;
}
