import { getContext, setContext } from "svelte";

/** What a person opened or chose on each page. It lasts as long as the window. */
type Choices = Map<string, unknown>;
const pages = new Map<string, Choices>();
const KEPT_PAGE = Symbol("kept-page");

export function choicesOn(page: string): Choices {
  let choices = pages.get(page);
  if (!choices) pages.set(page, choices = new Map());
  return choices;
}

/** Names the page that the parts below this component belong to. */
export function keepsPage(page: string): void { setContext(KEPT_PAGE, choicesOn(page)); }

/** A choice that is still there when the person comes back to its page. Outside of a kept page, such
 *  as in a preview, it lasts as long as its component. */
export function kept<T>(part: string, first: T): { value: T } {
  const choices = getContext<Choices | undefined>(KEPT_PAGE);
  let value = $state.raw(choices?.has(part) ? choices.get(part) as T : first);
  return {
    get value() { return value; },
    set value(next) { value = next; choices?.set(part, next); },
  };
}
