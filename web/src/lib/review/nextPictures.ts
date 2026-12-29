import { chatMediaPreviewHref, preparePreviews } from "../chatMediaPreview";
import { is_one_text } from "../../../../server/tickets/logic/proposal_parts/contracts";
import { textPictures } from "../conversation/messageParts";
import type { ProposalCard } from "../proposalCard/layout";
import { cardPictures } from "../proposalCard/pictures";
import { designPreview } from "../proposalCard/picturePreview";

export function prepareNextPictures(screen: HTMLElement, card: ProposalCard) {
  // A design waits for the complete set. A strip shows about three pictures.
  const design = card.design && "html" in card.design;
  const hrefs = new Set<string>();
  const pictures = !card.design && is_one_text(card.structure)
    ? textPictures(String(card.values[card.structure[0]!.id] ?? "")).items
    : cardPictures(card.structure, card.values);
  for (const picture of pictures.slice(0, design ? 6 : 3)) {
    const { href, kind } = picture;
    if (kind !== "image") continue;
    if (!href.startsWith("/files/tickets/") || !href.includes("/filed/")) continue;
    const url = design ? designPreview(picture) : chatMediaPreviewHref(href);
    if (url) hrefs.add(url);
  }
  if (!hrefs.size) return;

  const controller = new AbortController();
  const ready = () => {
    const front = screen.querySelector("[data-deck-item]:not([data-deck-leaving]) [data-review-card]");
    if (!front || front.querySelector('[data-html-loading], [data-file-wait]:not([data-file-wait="failed"])')) return;
    observer.disconnect();
    void preparePreviews([...hrefs], controller.signal);
  };
  const observer = new MutationObserver(ready);
  // Let the new card mount its pictures before checking the loading shapes.
  const timer = setTimeout(() => {
    observer.observe(screen, { childList: true, subtree: true });
    ready();
  }, 300);
  return () => {
    clearTimeout(timer);
    observer.disconnect();
    controller.abort();
  };
}
