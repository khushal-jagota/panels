// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import script from "../../assets/htmlAnswers.js?raw";
import { noteWithAnswers, noteWithoutAnswers } from "../src/lib/htmlAnswers";
import { answersIn, forgetAnswers, hearAnswers } from "../src/lib/htmlAnswersKept.svelte";

// Risk: what the User chose and wrote does not reach the agent, or is gone when the page opens again.
// Gap: no other test runs the script that reads a page, or the store that keeps its answers.
const PAGE = `<form data-answers>
  <button name="Layout" value="Tabs">Tabs</button><button name="Layout" value="Cards">Cards</button>
  <input type="checkbox" name="Leave out" value="Usage"><input type="checkbox" name="Leave out" value="Machines" checked>
  <textarea name="Name"></textarea><input type="hidden" name="Poster 1"><input name="Color" value="Red">
</form><input name="Outside" value="no">`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Open the page as a frame does: its script talks to the page around it, which is this window. */
async function open(scope: string): Promise<() => void> {
  document.title = "Settings";
  document.body.innerHTML = PAGE;
  delete (globalThis as Record<string, unknown>).panelsAnswers;
  const added: [string, EventListenerOrEventListenerObject, unknown][] = [];
  const add = window.addEventListener.bind(window);
  const spy = vi.spyOn(window, "addEventListener").mockImplementation(((type: string, listener: EventListener, options: unknown) => {
    added.push([type, listener, options]);
    add(type, listener, options as boolean);
  }) as typeof window.addEventListener);
  const post = vi.spyOn(window, "postMessage").mockImplementation(((data: object) => {
    queueMicrotask(() => {
      const say = (message: object) => window.dispatchEvent(new MessageEvent("message", { source: window, data: message }));
      hearAnswers(scope, "/page.html", "page.html", data, say);
    });
  }) as typeof window.postMessage);
  (0, eval)(script);
  await settle();
  return () => {
    spy.mockRestore();
    post.mockRestore();
    for (const [type, listener, options] of added) window.removeEventListener(type, listener, options as boolean);
  };
}
const one = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

it("reads a marked form, keeps the answers for the next opening, and writes them under the note", async () => {
  const scope = "proposal:t_1:what_changes:1";
  let close = await open(scope);
  expect(answersIn(scope)).toMatchObject({ text: "Answers in “Settings”:\n- Leave out: Machines\n- Color: Red", count: 2, changed: false });

  one<HTMLButtonElement>('[value="Tabs"]').click();
  one<HTMLButtonElement>('[value="Cards"]').click();
  one<HTMLInputElement>('[value="Machines"]').click();
  one<HTMLTextAreaElement>("textarea").value = "One\nTwo";
  // A script of the page sets a hidden field, which gives no event.
  one<HTMLInputElement>('[type="hidden"]').setAttribute("value", "Love it");
  await settle();
  const text = "Answers in “Settings”:\n- Layout: Cards\n- Leave out: (empty)\n- Name: One\n  Two\n- Poster 1: Love it\n- Color: Red";
  expect(answersIn(scope)).toMatchObject({ text, count: 5, changed: true });
  close();

  close = await open(scope);
  expect(answersIn(scope).text).toBe(text);
  expect([one('[value="Cards"]').getAttribute("aria-pressed"), one<HTMLInputElement>('[value="Machines"]').checked, one<HTMLTextAreaElement>("textarea").value])
    .toEqual(["true", false, "One\nTwo"]);
  close();

  expect(noteWithAnswers("", text)).toBe(text);
  expect(noteWithoutAnswers(noteWithAnswers("My note", text), text)).toBe("My note");
  forgetAnswers(scope);
  expect(answersIn(scope).count).toBe(0);
});
