import { getContext, setContext } from "svelte";
import type { MediaSize } from "../../lib/mediaFrame";
import type { InlineEditDraft } from "../../lib/inlineEditDraft";
import type { PartPath } from "../../lib/proposalCard/partEdit";
import type { ProposalPart } from "../../lib/proposalCard/layout";

/** Saves the words of a finished result, one part at a time. */
export type PartEditor = {
  draft: (key: string) => InlineEditDraft;
  save: (path: PartPath, raw: string, replaced: string) => Promise<unknown>;
};

/** What each part of one card shares. */
export type CardContext = {
  /** After an edit of the text, the HTML can disagree with it. */
  edited: boolean;
  /** On the page of a Worker type, a person changes the parts in place. Each part then says its
   *  path, and takes the focus. Pictures and files do not open. */
  editing?: boolean;
  /** Set for a finished result, whose words a person changes where they stand. */
  edit?: PartEditor;
  /** Opens a picture of the card in the full view, which moves through all of them. */
  openPicture?: (address: string, from: HTMLElement | null) => void;
  /** Set for a part inside an author's design. It becomes HTML once, with these pictures and pages. */
  still?: { picture: (address: string) => string; page: (address: string) => string; size: (address: string) => MediaSize | null };
};
const KEY = Symbol("proposal card");
export const cardContext = (): CardContext => getContext(KEY);
export const setCardContext = (context: CardContext) => setContext(KEY, context);

/** What names a part on a card that a person edits. `within` is the items around it. */
export const editMarks = (card: CardContext, part: ProposalPart, within: string) => (card.editing ? {
  "data-path": within ? `${within}.${part.id}` : part.id, tabindex: 0, role: "group", "aria-label": `Edit ${part.label}`
} : {});
