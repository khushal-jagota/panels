import { expect, it } from "vitest";
import { render } from "svelte/server";
import PageDocument from "../src/components/pageKit/PageDocument.svelte";

it("keeps card links separate from plain titles, code and unsafe destinations", () => {
  const { body } = render(PageDocument, { props: { document: {
    kind: "headroom.page", version: 1, title: "[Plans](/files/report.md)", summary: "See [Guide][g]\n\n[g]: /files/guide.html",
    blocks: [{ type: "callout", id: "next", tone: "neutral",
      text: "[Setup](/files/setup.html) and [Plan](https://example.org/a(b))\n`[sample](url)` [bad](javascript:bad)" }]
  } } });
  expect(body).toContain('href="/files/setup.html"');
  expect(body).toContain('href="https://example.org/a(b)"');
  expect(body).toContain('target="_blank"');
  expect(body).toContain("[sample](url)");
  expect(body).not.toContain('href="javascript:');
  expect(body).not.toContain("/files/report.md");
  expect(body).toContain("Plans");
  expect(body).toContain('href="/files/guide.html"');
  expect(body).not.toContain("[g]:");
});
