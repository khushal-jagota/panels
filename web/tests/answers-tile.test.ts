// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { expect, it } from "vitest";
import AnswersTile from "../src/components/AnswersTile.svelte";
import type { GoingAnswers } from "../src/lib/htmlAnswers";
import { answersIn, forgetAnswers, hearAnswers, placeAnswers } from "../src/lib/htmlAnswersKept.svelte";
import { closeMediaViewer, mediaViewer } from "../src/lib/mediaViewer.svelte";

// Risk: an answer goes to the agent and the User cannot see it, or sees another value than the one that goes.
// Gap: the other tests read the text that goes, not what the app draws of it.
const words = (element: Element | null) => element?.textContent?.replace(/\s+/g, " ").trim();
const rows = () => [...document.querySelectorAll("[data-answers-sheet] dl > div")].map(words);

it("says on the tile that there are more answers, and opens each one in full", () => {
  const kept = new SvelteMap<string, GoingAnswers[]>();
  const long = "Winter plants need less water than you think.\n\nPut them near a window.";
  const answer = (name: string, value: string) => ({ name, words: value });
  kept.set("going", [
    { title: "Product page", answers: [answer("Photo", "Square"), answer("Price", "Beside the button"), answer("Button", "Gre\u200ben")] },
    { title: "Delivery", answers: [answer("Day", "At checkout"), answer("Cost", "Free"), answer("Words", long)] }
  ]);
  const tile = mount(AnswersTile, { target: document.body, props: { get going() { return kept.get("going")!; } } });
  const button = document.querySelector<HTMLButtonElement>("[data-answers-tile]")!;
  expect(words(button)).toMatch(/^Your answers: Photo Square Price Beside the button Button Gre.+en Day At checkout 2 more$/);
  expect(button.textContent).not.toContain("\u200b");

  button.click();
  flushSync();
  expect([...document.querySelectorAll("[data-answers-sheet] h2")].map(words)).toEqual(["Product page", "Delivery"]);
  expect(rows()).toHaveLength(6);
  expect(document.querySelector("[data-answers-sheet] section:last-child dl > div:last-child dd")!.textContent).toBe(long);
  expect(document.querySelector("[data-media-viewer] [download]")).toBeNull();

  // A page can change its answer while the view is open.
  kept.set("going", [{ title: "", answers: [answer("Photo", "Wide")] }]);
  flushSync();
  expect(rows()).toEqual(["PhotoWide"]);
  expect(words(button)).toBe("Your answers: Photo Wide");
  closeMediaViewer();
  expect(mediaViewer.viewed).toBeNull();
  expect(document.activeElement).toBe(button);
  void unmount(tile);
});

it("lists the answers in the order of the card, also when a later page loads first", () => {
  const scope = "proposal:t_1:design:1";
  placeAnswers(scope, "page");
  placeAnswers(scope, "delivery");
  const hear = (page: string, form: number, name: string) =>
    hearAnswers(scope, page, page, { panels: "answers", first: false, form, hidden: [], title: name, initial: [], fields: [[name, ["Yes"]]] }, () => {});
  hear("delivery", 1, "Day");
  hear("page", 1, "Photo");
  expect(answersIn(scope).going.map(({ title }) => title)).toEqual(["Photo", "Day"]);
  expect(answersIn(scope).text.indexOf("Photo")).toBeLessThan(answersIn(scope).text.indexOf("Day"));
  forgetAnswers(scope);
});
