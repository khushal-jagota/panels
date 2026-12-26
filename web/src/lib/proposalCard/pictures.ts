import type { ViewedMedia } from "../mediaViewer.svelte";
import { cardValue, type CardValues, type ImageValue, type ProposalPart } from "./layout";

/** All pictures of a card in the order of its parts, for the view that moves between them. */
export function cardPictures(parts: readonly ProposalPart[], values: CardValues): ViewedMedia[] {
  return parts.flatMap((part): ViewedMedia[] => {
    const value = cardValue(values, part.id);
    if (value === undefined) return [];
    if (part.kind === "items") return (value as CardValues[]).flatMap((item) => cardPictures(part.parts, item));
    if (part.kind !== "images") return [];
    return (value as readonly ImageValue[]).map(({ address, caption }) => ({
      href: address, label: caption || part.label, kind: "image", downloadName: decodeURIComponent(address.split("/").at(-1) ?? ""),
    }));
  });
}
