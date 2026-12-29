import type { ViewedMedia } from "../mediaViewer.svelte";
import { cardValue, type CardValues, type ImageValue, type ProposalPart } from "./layout";

export type CardPicture = ViewedMedia & { bytes?: number };

/** All pictures of a card in the order of its parts, for the view that moves between them. */
export function cardPictures(parts: readonly ProposalPart[], values: CardValues): CardPicture[] {
  return parts.flatMap((part): CardPicture[] => {
    const value = cardValue(values, part.id);
    if (value === undefined) return [];
    if (part.kind === "items") return (value as CardValues[]).flatMap((item) => cardPictures(part.parts, item));
    if (part.kind !== "images") return [];
    return (value as readonly ImageValue[]).map(({ address, caption, byte_count }) => ({
      href: address, bytes: byte_count, label: caption || part.label, kind: "image", downloadName: decodeURIComponent(address.split("/").at(-1) ?? ""),
    }));
  });
}
