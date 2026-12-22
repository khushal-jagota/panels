import { getContext, setContext } from "svelte";

/** What each part of one card shares. */
export type CardContext = {
  /** The links in the text of the proposal. */
  links: ReadonlySet<string>;
  /** After an edit of the text, the HTML can disagree with it. */
  edited: boolean;
  /** Set for a part inside an author's design. It becomes HTML once, with these pictures and pages. */
  still?: { picture: (address: string) => string; page: (address: string) => string };
};
const KEY = Symbol("proposal card");
export const cardContext = (): CardContext => getContext(KEY);
export const setCardContext = (context: CardContext) => setContext(KEY, context);
