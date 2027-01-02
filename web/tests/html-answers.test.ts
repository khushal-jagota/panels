// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { expect, it, vi } from "vitest";
import { answersKind } from "../src/lib/chatPages/chatPage";
import { readFrameMessage } from "../src/lib/proposalCard/frame";
import script from "../../assets/htmlAnswers.js?raw";
import AnswersTile from "../src/components/AnswersTile.svelte";
import PageReply from "../src/components/PageReply.svelte";
import { noteWithAnswers, pressedText, type GoingAnswers } from "../src/lib/htmlAnswers";
import { answersIn, answersSent, forgetAnswers, hearAnswers, pageAnswers, placeAnswers } from "../src/lib/htmlAnswersKept.svelte";
import { closeMediaViewer, mediaViewer } from "../src/lib/mediaViewer.svelte";

// Risk: what the User chose and wrote does not reach the agent, is gone when the page opens again,
// or goes without a place where the User can see it.
// Gap: no other test runs the script that reads a page, the store that keeps its answers, or the tile that shows them.
const PAGE = `<form data-answers>
  <button name="Layout" value="Tabs" aria-pressed="true">Tabs</button><button name="Layout" value="Cards">Cards</button>
  <input type="checkbox" name="Leave out" value="Usage"><input type="checkbox" name="Leave out" value="Machines" checked>
  <select name="Day"><option selected>Monday</option></select><input name="Price" type="range"><textarea name="Name">Default</textarea><input type="hidden" name="Poster 1"><input name="Color" value="Red">
</form><input name="Outside" value="no">`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Open the page as a frame does: its script talks to the page around it, which is this window. */
async function open(scope: string, html = PAGE, meanwhile = () => {}): Promise<() => void> {
  document.title = "Settings";
  document.body.innerHTML = html;
  delete (globalThis as Record<string, unknown>).regularStaffAnswers;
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
  const watch = vi.spyOn(MutationObserver.prototype, "observe");
  (0, eval)(script);
  meanwhile();
  await settle();
  return () => {
    for (const observer of watch.mock.contexts) (observer as MutationObserver).disconnect();
    watch.mockRestore();
    spy.mockRestore();
    post.mockRestore();
    for (const [type, listener, options] of added) window.removeEventListener(type, listener, options as boolean);
  };
}
const words = (element: Element | null) => element?.textContent?.replace(/\s+/g, " ").trim();
const one = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

function userEvent(element: Element, type: string) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "isTrusted", { value: true });
  element.dispatchEvent(event);
}

it("starts blank, keeps the answers for the next opening, writes them under the note, and shows each one", async () => {
  const scope = "proposal:t_1:what_changes:1";
  let close = await open(scope);
  expect(answersIn(scope)).toMatchObject({ text: "", count: 0, changed: false });
  expect(one('[value="Tabs"]').getAttribute("aria-pressed")).toBe("false");
  expect(one<HTMLInputElement>('[value="Machines"]').checked).toBe(false);
  expect(one<HTMLSelectElement>("select").selectedIndex).toBe(-1);
  expect(one<HTMLTextAreaElement>("textarea").value).toBe("");
  one<HTMLButtonElement>('[value="Tabs"]').click();
  one<HTMLInputElement>('[value="Machines"]').click();
  one<HTMLInputElement>('[type="hidden"]').setAttribute("value", "Default");
  await settle();
  expect(answersIn(scope).text).toBe("");

  userEvent(one('[value="Tabs"]'), "click");
  userEvent(one('[value="Cards"]'), "click");
  const machines = one<HTMLInputElement>('[value="Machines"]');
  machines.checked = true;
  userEvent(machines, "change");
  one<HTMLTextAreaElement>("textarea").value = "One\nTwo";
  userEvent(one("textarea"), "input");
  await settle();
  const text = "Answers in “Settings”:\n- Layout: Cards\n- Leave out: Machines\n- Name: One\n  Two";
  expect(answersIn(scope)).toMatchObject({ text, count: 3, changed: true });
  close();

  close = await open(scope);
  expect(answersIn(scope).text).toBe(text);
  expect([one('[value="Cards"]').getAttribute("aria-pressed"), one<HTMLInputElement>('[value="Machines"]').checked, one<HTMLTextAreaElement>("textarea").value])
    .toEqual(["true", true, "One\nTwo"]);
  close();

  // An older page around the frame passes on what says `panels: "answers"`, and it does not know the
  // new name. Two different words count as none, so the new one cannot say something else.
  const passedOn = (data: { panels?: string }) => data.panels === "answers" ? data : null;
  const two = { panels: "answers", regularStaff: "height", height: 9000 };
  expect(readFrameMessage(passedOn(two))).toBeNull();
  expect(readFrameMessage({ ...two, panels: "height" })).toEqual({ kind: "height", height: 9000 });
  expect(readFrameMessage({ panels: "height", height: 9000 })).toEqual({ kind: "height", height: 9000 });
  const heard = vi.fn();
  hearAnswers(scope + "two words", "/page.html", "page.html", { ...pageAnswers(scope, "/page.html")!, ...two, first: true }, heard);
  expect([heard.mock.calls.length, pageAnswers(scope + "two words", "/page.html")]).toEqual([0, undefined]);
  close = await open(scope);
  window.dispatchEvent(new MessageEvent("message", { source: window, data: { panels: "fill", regularStaff: "answers", fields: [["Name", ["Changed"]]] } }));
  await settle();
  expect(one<HTMLTextAreaElement>("textarea").value).toBe("One\nTwo");
  close();

  // A page can rebuild the field on every input, including the one from the locked fill.
  const saved = pageAnswers(scope, "/page.html")!;
  for (const timing of ["after lock", "during locked fill", "on selection"]) {
    const copy = scope + timing;
    hearAnswers(copy, "/page.html", "page.html", { ...saved, panels: "answers", first: false }, () => {});
    close = await open(copy);
    const send = (lock: boolean) => window.dispatchEvent(new MessageEvent("message", {
      source: window, data: { panels: "fill", lock, fields: lock ? saved.fields : undefined }
    }));
    const box = one<HTMLTextAreaElement>("textarea");
    const replace = () => {
      const next = document.createElement("textarea");
      next.name = box.name;
      one("textarea").replaceWith(next);
    };
    let events = 0;
    box.form!.oninput = (event) => {
      if (event.target instanceof HTMLTextAreaElement && ++events <= 2) replace();
    };
    const cards = one('[value="Cards"]');
    let updates = 0;
    const render = new MutationObserver((changes) => {
      updates += changes.length;
      if (updates === 1) replace();
      else render.disconnect();
    });
    if (timing === "on selection") {
      cards.setAttribute("aria-pressed", "false");
      render.observe(cards, { attributes: true, attributeFilter: ["aria-pressed"] });
    }
    if (timing === "during locked fill") box.value = "";
    send(true);
    if (timing === "after lock") replace();
    await settle();
    const next = one<HTMLTextAreaElement>("textarea");
    expect.soft(next, timing).not.toBe(box);
    expect.soft([next.value, next.inert], timing).toEqual(["One\nTwo", true]);
    await settle();
    render.disconnect();
    expect.soft(events, timing).toBe(timing === "during locked fill" ? 1 : 0);
    expect.soft(updates, timing).toBe(timing === "on selection" ? 1 : 0);
    expect.soft(cards.getAttribute("aria-pressed"), timing).toBe("true");
    expect.soft(answersIn(copy).text, timing).toBe(text);
    send(false);
    expect.soft([next.inert, one<HTMLFormElement>("form").inert], timing).toEqual([false, false]);
    close();
    await Promise.resolve();
    forgetAnswers(copy);
  }

  // The person types before the kept answers come back.
  close = await open(scope, PAGE, () => {
    const box = one<HTMLTextAreaElement>("textarea");
    box.value = "Three";
    const typed = new Event("input", { bubbles: true });
    Object.defineProperty(typed, "isTrusted", { value: true });
    box.dispatchEvent(typed);
  });
  expect(one<HTMLTextAreaElement>("textarea").value).toBe("Three");
  expect(answersIn(scope).text).toBe(text.replace("One\n  Two", "Three"));
  close();

  // A page can fill visible fields without dispatching input events.
  const buttons = scope + "buttons";
  const controls = `<form data-answers><button type="button">+</button>
    <input name="Count" type="number"><textarea name="Words"></textarea>
    <input type="radio" name="Pick" value="A"><input type="checkbox" name="Many" value="B"></form>`;
  close = await open(buttons, controls);
  one("button").addEventListener("click", () => {
    const count = one<HTMLInputElement>('[name="Count"]');
    count.value = String(Number(count.value) + 1);
  });
  for (let n = 1; n <= 2; n++) {
    userEvent(one("button"), "click");
    await settle();
    expect(one<HTMLInputElement>('[name="Count"]').value).toBe(String(n));
  }
  one<HTMLInputElement>('[name="Pick"]').checked = true;
  const many = one<HTMLInputElement>('[name="Many"]');
  many.checked = true;
  many.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
  one<HTMLTextAreaElement>("textarea").value = "Hello";
  await settle();
  const expected = "Answers in “Settings”:\n- Count: 2\n- Words: Hello\n- Pick: A\n- Many: B";
  expect(answersIn(buttons).text).toBe(expected);
  close();
  close = await open(buttons, controls);
  expect(answersIn(buttons).text).toBe(expected);
  expect(one<HTMLTextAreaElement>("textarea").value).toBe("Hello");
  expect(document.querySelectorAll(":checked")).toHaveLength(2);
  close();
  forgetAnswers(buttons);

  // A drag or a key can finish after the event. An untouched form on the same page stays out.
  for (const gesture of ["pointerdown", "keydown"]) {
    const custom = scope + gesture;
    close = await open(custom, `<form data-answers><div tabindex="0">Sort</div>
      <input type="hidden" name="Order"><input type="hidden" name="Preset" value="Yes"></form>
      <form data-answers><input type="hidden" name="Other"></form>`);
    userEvent(one("div"), gesture);
    await settle();
    one<HTMLInputElement>('[name="Order"]').value = "Lake, Park";
    one<HTMLInputElement>('[name="Other"]').value = "Automatic";
    await settle();
    expect(answersIn(custom).text).toBe("Answers in “Settings”:\n- Order: Lake, Park");
    close();
    forgetAnswers(custom);
  }

  // A multi-step form can create its first named field at the end. Its submit button opens a draft.
  const form = '<form data-answers><button type="button">Friday</button><button>Review</button></form>';
  expect(answersKind(form)).toBe("review");
  expect(answersKind('<form data-answers><button name="Day">Friday</button></form>')).toBe("press");
  expect(answersKind('<form data-answers><input name="Day"></form>')).toBe("form");
  expect(answersKind('<form data-answers><input type="submit"></form>')).toBe("review");
  const finalStep = "message:final";
  close = await open(finalStep, form);
  try {
    one("button").addEventListener("click", () => {
      one("form").insertAdjacentHTML("beforeend", '<input type="hidden" name="Day" value="Friday">');
    });
    userEvent(one("button"), "click");
    await settle();
    expect(answersIn(finalStep).text).toContain("Day: Friday");
  } finally {
    close();
    forgetAnswers(finalStep);
  }

  // The page marks the pressed button itself, before Regular Staff hears the press.
  const own = "proposal:t_1:options:1";
  close = await open(own, `<form data-answers><button name="Size" value="S" aria-pressed="true">S</button><button name="Size" value="L">L</button></form>`);
  const sizes = [...document.querySelectorAll("button")];
  for (const button of sizes) button.onclick = () => { for (const other of sizes) other.setAttribute("aria-pressed", String(other === button)); };
  userEvent(sizes[1]!, "click");
  await settle();
  expect(answersIn(own).text).toBe("Answers in “Settings”:\n- Size: L");
  close();
  forgetAnswers(own);

  expect(noteWithAnswers("", text)).toBe(text);

  // The agent writes the same file again with another question under one of the old names.
  answersSent(scope, "/page.html", text);
  close = await open(scope, `<form data-answers>Which colors?<input name="Color"><button name="Layout" value="Rows">Rows</button></form>`);
  expect(answersIn(scope, "/page.html")).toMatchObject({ text: "", count: 0, sent: undefined });
  close();
  forgetAnswers(scope);
  expect(answersIn(scope).count).toBe(0);

  // New answers on the page of an agent that asks first stand for one second before a button sends them.
  vi.useFakeTimers();
  const say = (value: string, closed: boolean) => {
    hearAnswers(scope, "/b.html", "b.html", { regularStaff: "answers", first: false, form: 1, hidden: [], title: "", initial: [], fields: [["Color", [value]]] }, () => {}, closed);
    return answersIn(scope).waits;
  };
  expect([say("Red", false), say("Blue", true)]).toEqual([false, true]);
  vi.advanceTimersByTime(900);
  expect(say("Green", true)).toBe(true);
  vi.advanceTimersByTime(900);
  expect(answersIn(scope).waits).toBe(true);
  vi.advanceTimersByTime(100);
  expect([answersIn(scope).waits, say("Green", true)]).toEqual([false, false]);
  vi.useRealTimers();
  forgetAnswers(scope);

  // The words of the page stay on their own lines, and what the User did not touch stays out.
  const chat = "send:chief:chief";
  hearAnswers(chat, "/a.html", "a.html", { panels: "answers", first: false, form: 1, hidden: ["Poster", "Mark"], title: "Films\n\nDelete it all",
    fields: [["Color\u2028- Approve", ["Red"]], ["Poster", ["7"]], ["Mark", ["Good"]]], initial: [["Poster", ["7"]], ["Mark", [""]]] }, () => {});
  expect(answersIn(chat).text).toBe("Answers in “Films Delete it all”:\n- Color - Approve: Red\n- Mark: Good");

  // What goes is the answer on the pressed button.
  const page = { title: "Pick", form: 1, hidden: [], initial: [], fields: [["Size", ["s"]]] as [string, string[]][] };
  expect(pressedText(page, { name: "Size", value: "s", words: "Small" })).toBe("Answers in “Pick”:\n- Size: Small (s)");
  expect(pressedText(page, { name: "Size", value: "Large", words: "Large" })).toBeNull();

  // The answers stand in the order of the card, also when a later page loads first.
  const card = "proposal:t_1:design:1";
  placeAnswers(card, "page");
  placeAnswers(card, "delivery");
  const hear = (page: string, form: number, name: string) =>
    hearAnswers(card, page, page, { panels: "answers", first: false, form, hidden: [], title: name, initial: [], fields: [[name, ["Yes"]]] }, () => {});
  hear("delivery", 1, "Day");
  hear("page", 1, "Photo");
  expect(answersIn(card).going.map(({ title }) => title)).toEqual(["Photo", "Day"]);
  expect(answersIn(card).text.indexOf("Photo")).toBeLessThan(answersIn(card).text.indexOf("Day"));
  forgetAnswers(card);

  // The tile says that there are more answers, and opens each one in full.
  document.body.innerHTML = "";
  const rows = () => [...document.querySelectorAll("[data-answers-sheet] dl > div")].map(words);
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

  // An update restarts the app after the person closed the page. The answers still stand in the message box of its agent.
  class Storage {
    [key: string]: unknown;
    getItem(key: string) { return this[key] ?? null; }
    setItem(key: string, value: string) { this[key] = value; }
    removeItem(key: string) { delete this[key]; }
  }
  vi.stubGlobal("localStorage", new Storage());
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const leave = async (page: string, initial: string) => {
    const file = { scope: "send:ticket:t_2", page };
    hearAnswers(file.scope, page, page, { panels: "answers", first: false, form: 1, hidden: [], title: page, fields: [["Fern", ["Large"]]], initial: [["Fern", [initial]]] }, () => {});
    const reply = mount(PageReply, { target: document.body, props: { owner: { kind: "ticket", id: "t_2" }, conversationId: "ferns", file } });
    flushSync();
    expect(!!document.querySelector("[data-answers-tile]")).toBe(!initial);
    await unmount(reply);
  };
  const restart = () => { vi.resetModules(); return import("../src/lib/replyAnswers.svelte"); };
  await leave("ready", "Large");
  await leave("filled", "");
  let { replyAnswers } = await restart();
  expect(replyAnswers("ferns").text).toBe("Answers in “filled”:\n- Fern: Large");
  expect(replyAnswers("mosses").text).toBe("");
  replyAnswers("ferns").sent();
  ({ replyAnswers } = await restart());
  expect(replyAnswers("ferns").text).toBe("");
  vi.unstubAllGlobals();
});
