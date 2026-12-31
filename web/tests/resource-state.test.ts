import { createRawSnippet } from "svelte";
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";

import ResourceState from "../src/components/ResourceState.svelte";

const children = createRawSnippet(() => ({
  render: () => `<div data-the-data="1">the data</div>`
}));

const failure = { code: "http_500", message: "The server failed." };
const noAnswer = { code: "network", message: "The server did not answer." };
const noAnswerInTime = { code: "timeout", message: "The server did not answer in time." };

function body(props: Record<string, unknown>): string {
  return render(ResourceState, {
    props: { loadingText: "Loading...", shape: "rows", children, ...props }
  }).body;
}

describe("ResourceState", () => {
  it("keeps the data on screen and puts the failed read above it", () => {
    const markup = body({ error: failure, hasData: true });

    expect(markup).toContain("data-the-data");
    expect(markup).toContain("The server failed.");
    expect(markup.indexOf("error-line")).toBeLessThan(markup.indexOf("data-the-data"));

    for (const error of [noAnswer, noAnswerInTime]) {
      const quiet = body({ error, hasData: true });
      expect(quiet).toContain("data-the-data");
      expect(quiet).not.toContain("error-line");
    }
  });

  it("shows the error alone when there is nothing to show yet", () => {
    const markup = body({ error: failure, hasData: false });

    expect(markup).toContain("The server failed.");
    expect(markup).not.toContain("data-the-data");

    for (const error of [noAnswer, noAnswerInTime]) {
      const waiting = body({ error, hasData: false });
      expect(waiting).toContain("Can't load this until Regular Staff is back.");
      expect(waiting).not.toContain(error.message);
    }
  });

  it("keeps stale data through a refresh without a skeleton or loading announcement", () => {
    const markup = body({ loading: true, hasData: true });
    expect(markup).toContain("data-the-data");
    expect(markup).not.toContain('aria-hidden="true"');
    expect(markup).toMatch(/role="status">(?:<!--.*?-->)*<\/span>/);
    expect(markup).not.toContain("Loading...");
  });

  it("begins a cold wait busy and silent, before admitting decorative shapes", () => {
    const markup = body({ loading: true });
    // The status must close before the busy root opens, because aria-busy defers the
    // announcement.
    const elements = markup.replace(/<!--[\s\S]*?-->/g, "").trim();
    expect(elements).toMatch(/^<span class="skeleton-status" role="status"><\/span>\s*<div[^>]*aria-busy="true"/);
    expect(markup).toContain('class="skeleton-status"');
    expect(markup).not.toContain('aria-hidden="true"');
    expect(markup).not.toContain("Loading...");
    expect(markup).toContain('aria-busy="true"');
    expect(markup).not.toContain("data-the-data");
  });

});
