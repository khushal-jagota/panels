import type { Attachment } from "svelte/attachments";
import { blend } from "../motion/engine";

/** The text lights up once when it changes while the person looks at it. */
export function lightsOnChange(text: () => string): Attachment<HTMLElement> {
  let before: string | null = null;
  return (node) => {
    const now = text();
    if (before !== null && before !== now) {
      const { selected, none } = { selected: getComputedStyle(node).getPropertyValue("--wash-selected"), none: "transparent" };
      blend(node, [{ backgroundColor: selected }, { backgroundColor: none }], "colour");
    }
    before = now;
  };
}
