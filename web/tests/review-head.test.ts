// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import { expect, it } from "vitest";
import ReviewHead from "../src/components/ReviewHead.svelte";
import { reactiveProps } from "./support/reactiveProps.svelte";

// Risk: a recap that an agent writes while the owner reads takes another line, and the button under the pointer moves.
it("shows the recap under the title, and a newer one only after an act of the owner", async () => {
  const props = reactiveProps<{ recap: string; part?: string; title: ReturnType<typeof createRawSnippet> }>({
    recap: "Two photos are missing.", part: "proposal 1", title: createRawSnippet(() => ({ render: () => "<h1>Shop</h1>" })),
  });
  const head = mount(ReviewHead, { target: document.body, props });
  const words = () => { flushSync(); return document.body.textContent!.replace(/\s+/g, " ").trim(); };
  expect(words()).toBe("Shop Two photos are missing.");
  props.recap = "All photos are here.";
  expect(words()).toBe("Shop Two photos are missing.");
  // The card leaves the screen.
  props.part = undefined;
  expect(words()).toBe("Shop Two photos are missing.");
  props.part = "message";
  expect(words()).toBe("Shop All photos are here.");
  props.recap = " ";
  props.part = "question";
  expect(words()).toBe("Shop");
  expect(document.querySelector("[data-review-recap]")).toBeNull();
  await unmount(head);
});
