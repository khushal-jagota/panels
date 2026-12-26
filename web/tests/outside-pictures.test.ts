// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { parseMarkdown, renderParsedMarkdown } from "../src/lib/markdownPipeline";
import { picturesAskFirst } from "../src/lib/markdown/outsidePictures";

// Risk: a picture from another site loads in a text while an agent program asks first, or it does
// not come back as a picture with full access. Gap: no test shows a picture from another site.
it("shows an outside picture as a link until every program has full access", () => {
  const outside = "https://other.example/fern.png?of=garden";
  const show = () => {
    document.body.replaceChildren(renderParsedMarkdown(parseMarkdown(`![Fern](${outside}) ![Own](/files/chief/own.png) [![In a link](${outside})](https://other.example/)`)));
    return [...document.querySelectorAll("img")].map((one) => one.alt);
  };
  // Before the home answers, the place is empty.
  expect(show()).toEqual(["Own"]);
  expect(document.body.textContent!.trim()).toBe("");
  // A text that is not on the screen yet waits too.
  const later = renderParsedMarkdown(parseMarkdown(`![Moss](${outside})`));
  picturesAskFirst(true);
  expect([later.textContent!.trim(), document.body.querySelectorAll("a").length]).toEqual(["Moss", 2]);
  expect(show()).toEqual(["Own"]);
  expect([...document.querySelectorAll("a")].map((one) => [one.textContent, one.getAttribute("href")])).toEqual([
    ["Fern", outside], ["In a link", "https://other.example/"],
  ]);
  picturesAskFirst(false);
  expect([...document.querySelectorAll("img")].map((one) => [one.alt, one.getAttribute("src")])).toEqual([["Fern", outside], ["Own", "/files/chief/own.png"], ["In a link", outside]]);
  expect(show()).toEqual(["Fern", "Own", "In a link"]);
});
