// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { createManagedMarkdownSurface } from "../src/lib/managedMarkdown";
import { parseMarkdown, renderParsedMarkdown } from "../src/lib/markdownPipeline";
import { textPictures } from "../src/lib/conversation/messageParts";
import { picturesAskFirst } from "../src/lib/markdown/outsidePictures";

// Risk: a picture from another site loads in a text while an agent program asks first, or it does
// not come back as a picture with full access. Gap: no test shows a picture from another site.
it("shows an outside picture as a link until every program has full access", () => {
  const outside = "https://other.example/fern.png?of=garden";
  const show = () => {
    document.body.replaceChildren(renderParsedMarkdown(parseMarkdown(`![Fern](${outside}) ![Own](/files/chief/own.png) [![In a link](${outside})](https://other.example/)`)));
    return [...document.querySelectorAll("img")].map((one) => one.alt);
  };
  // A text that a person edits keeps its picture, also before the home answers.
  const kept = () => [`![Fern](${outside} "A fern")`, `Old ![Fern](${outside}) [![In a link](${outside})](https://other.example/)`, `![Fern][f]\n\n[f]: ${outside}`].map((text) => {
    const host = document.createElement("div");
    const surface = createManagedMarkdownSurface(host, { mode: "editable" });
    surface.update(text);
    const saved = surface.read().trim();
    surface.destroy();
    return [text, saved];
  });
  const expectKept = () => { for (const [text, saved] of kept()) expect(saved).toBe(text); };
  expectKept();
  // The strip under a text loads its pictures by itself, so an outside one stays in the text.
  const strip = () => textPictures(`Ferns.\n\n![Fern](${outside})\n\n![Own](/files/chief/own.png)`).items.map((one) => one.label);
  expect(strip()).toEqual(["Own"]);
  // Before the home answers, the place is empty.
  expect(show()).toEqual(["Own"]);
  expect(document.body.textContent!.trim()).toBe("");
  // A text that is not on the screen yet waits too.
  const later = renderParsedMarkdown(parseMarkdown(`![Moss](${outside})`));
  picturesAskFirst(true);
  expectKept();
  expect(strip()).toEqual(["Own"]);
  expect([later.textContent!.trim(), document.body.querySelectorAll("a").length]).toEqual(["Moss", 2]);
  expect(show()).toEqual(["Own"]);
  expect([...document.querySelectorAll("a")].map((one) => [one.textContent, one.getAttribute("href")])).toEqual([
    ["Fern", outside], ["In a link", "https://other.example/"],
  ]);
  picturesAskFirst(false);
  expect(strip()).toEqual(["Fern", "Own"]);
  expect([...document.querySelectorAll("img")].map((one) => [one.alt, one.getAttribute("src")])).toEqual([["Fern", outside], ["Own", "/files/chief/own.png"], ["In a link", outside]]);
  expect(show()).toEqual(["Fern", "Own", "In a link"]);
});
