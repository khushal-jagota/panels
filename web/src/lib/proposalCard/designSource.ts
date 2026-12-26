/** The HTML of an author's design, filled with the values of one card. It stands in a sealed
 *  frame, which can load nothing of Panels, so all that it needs goes into it. */
import { flushSync, mount, unmount } from "svelte";
import cardCss from "../../components/proposalCard/card.css?raw";
import StillPart from "../../components/proposalCard/StillPart.svelte";
import { measureLocalMedia, type MediaSize } from "../mediaFrame";
import { appearance } from "../appearance.svelte";
import { fillDesign } from "./design";
import { filedHtml, pictureData } from "./filedHtml";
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
async function readAll(all: string[], read: (address: string) => Promise<string>): Promise<(address: string) => string> {
  const found = new Map(await Promise.all([...new Set(all)].map(async (address) => [address, await read(address)] as const)));
  return (address) => found.get(address) ?? "";
}

export async function designSource(card: ProposalCard, design: string): Promise<string> {
  const { structure, values } = card;
  const pictures = cardPictures(structure, values).map(({ href }) => href);
  const [template, picture, html] = await Promise.all([
    filedHtml(design),
    readAll(pictures, pictureData),
    readAll(pages(structure, values), filedHtml),
  ]);
  const sizes = new Map<string, MediaSize | null>(await Promise.all(pictures
    .map(async (address) => [address, await measureLocalMedia(picture(address), "image")] as const)));
  const page = (address: string) => frameDocument(html(address), frameThemeCss(appearance.theme), "part");
  const context = { edited: card.edited_at !== null, still: { picture, page, size: (address: string) => sizes.get(address) ?? null } };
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
  for (const [data, at] of new Map(pictures.map((address, at) => [picture(address), pictures.indexOf(address)] as const)))
    for (const quote of ['"', "'"]) filled = filled.replaceAll(`src=${quote}${data}${quote}`, (source) => `data-panels-picture="${at}" ${source}`);
  return `<style>${cardCss}</style>${filled}`;
}
