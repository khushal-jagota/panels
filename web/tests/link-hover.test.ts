import { describe, expect, it } from "vitest";
import { enterLinkPreview, getsLinkHover, leaveLinkPreview, linkHover, watchLinkHover } from "../src/lib/linkHover.svelte";
import { describeLink, sentFileRow } from "../src/lib/linkPreview/describe";
import { lineAt, placeAtLine, placeBesideCursor, showsWhole } from "../src/lib/linkPreview/place";
import { headingInMarkdown, titleInHtmlHead } from "../src/lib/linkPreview/reads";

const page = new URL("https://panels.test");
const files = "/files/tickets/t_abc12345/artifacts/";
const describeAt = (href: string, desktop = false, reviewCount: number | null = 2) => describeLink(new URL(href, page.origin), {
  page, desktop, reviewCount, words: "the words", openPage: { path: files + "open.html", title: "The open page" },
  ticketTitle: (id) => (id === "t_abc12345" ? "Links [hide](https://example.com) what they open" : null)
});
const row = (href: string, desktop = false, reviewCount: number | null = 2) => {
  const preview = describeAt(href, desktop, reviewCount);
  if (preview?.kind !== "row") throw new Error(`no row for ${href}`);
  return preview.row;
};
const IN_BROWSER = "Opens the file in the browser";

describe("describeLink", () => {
  it("names each file by its kind", () => {
    const expected = {
      "opens-by-day.csv": { object: "table", title: "opens-by-day.csv", line: "CSV file" },
      "plan.pdf": { object: "pdf", title: "plan.pdf", line: "PDF" },
      "icons.zip": { object: "zip", title: "icons.zip", line: "ZIP file", out: IN_BROWSER },
      "LICENSE": { object: "doc", title: "LICENSE", line: "File", out: IN_BROWSER },
      "knock.mp3": { object: "sound", title: "knock.mp3", line: "Sound" },
      "list.png": { object: "image", title: "list.png", line: "Image", picture: "image" },
      "open.webm": { object: "image", title: "open.webm", line: "Video", picture: "video" }
    };
    expect(Object.fromEntries(Object.keys(expected).map((name) => [name, row(files + name)]))).toEqual(expected);
  });

  it("reads a page's own title late, and has the file name when there is none", () => {
    const expected = { kind: "row", name: "findings.html", row: { object: "html", title: null, line: "HTML page" }, read: { kind: "html-title", href: files + "findings.html" } };
    expect(describeAt(files + "findings.html?theme=dark#end")).toEqual(expected);
    expect(describeAt("/#/preview?source=ticket&ticket=t_abc12345&path=artifacts%2Ffindings.html")).toEqual(expected);
    expect(describeAt("/files/managers/si_one/plan.md")).toMatchObject({ name: "plan.md", read: { kind: "markdown-heading" } });
  });

  it("reads nothing for a link to its own page", () => {
    expect(describeAt(files + "open.html#part")).toMatchObject({ row: { title: "The open page" }, read: null });
  });

  it("knows the size of a file from a conversation before it opens", () => {
    const href = "/api/conversation/conversations/c-1/files/f-1";
    expect(describeAt(href)).toMatchObject({ read: { kind: "sent-file", href } });
    expect(sentFileRow(href, "image/png")).toMatchObject({ row: { picture: "image", line: "Image" }, read: { kind: "picture", href } });
    expect(sentFileRow(href, "text/plain")).toMatchObject({ row: { object: "doc", line: "File" }, read: null });
  });

  it("gives a Ticket, a Manager and The Boss the sidebar's own preview", () => {
    expect(describeAt("/#/workspace/t_abc12345")).toEqual({ kind: "holder", holder: { kind: "ticket", id: "t_abc12345" } });
    expect(describeAt("/#/workspace/manager/si_one")).toEqual({ kind: "holder", holder: { kind: "manager", id: "si_one" } });
    // The app does not hold every Manager, such as a settled one.
    expect(describeAt("/#/workspace/m_settled1")).toEqual({ kind: "holder", holder: { kind: "manager", id: "m_settled1" } });
    expect(describeAt("/#/workspace/si_one")).toEqual({ kind: "holder", holder: { kind: "manager", id: "si_one" } });
    expect(describeAt("/#/chief")).toMatchObject({ kind: "holder", holder: { kind: "chief" } });
  });

  it("names a screen, and says how many wait in Review", () => {
    expect(row("/#/review")).toEqual({ object: "review", title: "Review", line: "2 to review" });
    expect(row("/#/review", false, 0).line).toBe("Nothing to review");
    expect(row("/#/settings/usage")).toEqual({ object: "usage", title: "Usage", line: "Limits and tokens" });
    expect(row("/#/settings/appearance")).toEqual({ object: "settings", title: "Appearance", line: "Settings" });
    expect(row("/#/workspace")).toEqual({ object: "screen", title: "Workspace", line: "Screen" });
  });

  it("names an app preview after its Ticket, and reads the title of a Ticket it does not hold", () => {
    const build = "a".repeat(32);
    expect(describeAt(`/dev/tickets/t_abc12345/${build}/`)).toMatchObject({ row: { object: "app", title: "Links hide what they open", line: "App preview" }, read: null });
    expect(describeAt(`/dev/tickets/t_zzz99999/${build}/`)).toMatchObject({ row: { title: null }, name: "the words", read: { kind: "ticket-title", ticketId: "t_zzz99999" } });
  });

  it("shows an outside page by its site and path, and never reads it", () => {
    expect(describeAt("https://www.example.com/docs/css/easing-function?x=1")).toEqual({
      kind: "row", name: "example.com", read: null,
      row: { object: "site", title: "example.com", line: "Website", path: { start: "docs/css/", end: "easing-function" }, out: "Opens in a new tab" }
    });
    expect(row("https://example.com/", true)).toEqual({ object: "site", title: "example.com", line: "Website", out: "Opens in the browser" });
    expect(row("https://github.com/example/panels/pull/214/files")).toMatchObject({ object: "pr", title: "Pull request 214", line: "example/panels on GitHub" });
  });

  it("says that an email and an app link leave Panels, and a script has no preview", () => {
    expect(row("mailto:someone@example.com")).toEqual({ object: "mail", title: "someone@example.com", line: "Email", out: "Opens the email app" });
    expect(row("figma://file/1")).toEqual({ object: "link", title: "Figma link", line: "Link to an app", out: "Opens its app" });
    expect(describeAt("javascript:void(0)")).toBeNull();
  });
});

describe("the name inside a file", () => {
  it("is the title of a page with its character references, or nothing", () => {
    expect(titleInHtmlHead("<html><head><title>\n  Plan &amp; review &#8212; v2 </title>")).toBe("Plan & review — v2");
    expect(titleInHtmlHead("<html><head><title> </title>")).toBeNull();
    expect(titleInHtmlHead("<html><body>no title")).toBeNull();
  });

  it("is the first heading of a document, past front matter and code", () => {
    expect(headingInMarkdown("---\ntitle: x\n---\n\n```sh\n# not this\n```\n\n## The **three** `timings`\n")).toBe("The three timings");
    expect(headingInMarkdown("Only words.")).toBeNull();
  });
});

describe("the place of a preview", () => {
  const screen = { width: 800, height: 600 };
  const line = (left: number, top: number) => ({ left, top, right: left + 100, bottom: top + 20 });

  it("is below the line, or above it when only that side has room", () => {
    expect(placeAtLine(line(100, 100), { width: 300, height: 64 }, screen)).toEqual({ left: 96, top: 126, side: "bottom" });
    expect(placeAtLine(line(700, 560), { width: 300, height: 64 }, screen)).toEqual({ left: 492, top: 490, side: "top" });
  });

  it("is beside the cursor on a wide row, on the other side near the right edge, and inside the window", () => {
    const card = { width: 340, height: 200 };
    const place = (x: number, top = 100, width = 1000, words = false) => placeBesideCursor({ x, words }, { top, bottom: top + 32 }, card, { width, floor: 588 });
    expect(place(300)).toEqual({ left: 316, top: 100 });
    expect(place(900)).toEqual({ left: 544, top: 100 });
    expect(place(900, 100, 1000, true)).toEqual({ left: 648, top: 138 });
    expect(place(300, 560)).toEqual({ left: 316, top: 388 });
    expect(place(300, 100, 600)).toEqual({ left: 248, top: 138 });
    expect(place(300, 500, 600)).toEqual({ left: 248, top: 294 });
  });

  it("is at the line under the pointer when the link wraps", () => {
    const lines = [line(500, 100), line(20, 120)];
    expect(lineAt(lines, 60, 130)).toBe(lines[1]);
    expect(lineAt(lines, 0, 0)).toBe(lines[0]);
  });

  it("shows a picture whole when the frame would hide what it is", () => {
    expect(showsWhole({ width: 1200, height: 800 })).toBe(false);
    for (const [width, height] of [[600, 1300], [500, 500], [1600, 300], [200, 120]]) expect(showsWhole({ width, height })).toBe(true);
  });
});

describe("getsLinkHover", () => {
  const link = (inside: string | null, optedIn = false) => ({
    closest: (selector: string) => (selector === inside ? ({} as Element) : null),
    hasAttribute: (name: string) => name === "data-link-hover-on" && optedIn
  });

  it("on the Panels page, covers written links and opted-in links, not Panels' own controls", () => {
    expect(getsLinkHover(link(".markdown"), "written")).toBe(true);
    expect(getsLinkHover(link(null, true), "written")).toBe(true);
    expect(getsLinkHover(link(null), "written")).toBe(false);
  });

  it("covers every link in an artifact, and none in a link's own preview", () => {
    expect(getsLinkHover(link(null), "every")).toBe(true);
    expect(getsLinkHover(link("[data-link-hover]", true), "written")).toBe(false);
  });
});

describe("the link that the pointer is on", () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const window = {
    addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
    removeEventListener: () => undefined
  } as unknown as Window;
  const anchor = (href: string) => {
    const element = { href, contains: (other: unknown) => other === element, closest: (selector: string) => (selector.startsWith("a[href]") ? element : null), hasAttribute: () => false };
    return element;
  };
  const send = (name: string, target: unknown = null, buttons = 0) => listeners.get(name)!({ target, relatedTarget: null, pointerType: "mouse", buttons, clientX: 0, clientY: 0 });
  const [first, second] = [anchor("https://one.example/"), anchor("https://two.example/")];
  watchLinkHover(window, "every");

  it("comes back to the link whose preview the pointer enters, past a link that it crossed", () => {
    send("pointerover", first);
    const link = linkHover.link!;
    send("pointerout", first);
    send("pointerover", second);
    expect(linkHover.link?.url.host).toBe("two.example");
    enterLinkPreview(link);
    expect(linkHover.link).toBe(link);
    send("pointerdown");
    expect(linkHover.link).toBe(link);
  });

  it("stays closed after a key until the pointer leaves the link", () => {
    leaveLinkPreview();
    send("pointerover", first);
    send("keydown");
    send("pointerover", first);
    expect(linkHover.link).toBeNull();
    send("pointerout", first);
    send("pointerover", first);
    expect(linkHover.link?.url.host).toBe("one.example");
  });

  it("opens again after a key closed the preview that the pointer was on", () => {
    enterLinkPreview(linkHover.link!);
    send("keydown");
    leaveLinkPreview();
    send("pointerover", first);
    expect(linkHover.link?.url.host).toBe("one.example");
  });

  it("closes when the page changes under a pointer that rests", () => {
    expect(linkHover.link).not.toBeNull();
    send("hashchange");
    expect(linkHover.link).toBeNull();
  });

  it("opens again after a scroll that came just after the pointer left", () => {
    send("pointerout", first);
    send("pointerover", first);
    send("pointerout", first);
    send("scroll");
    send("pointerover", first);
    expect(linkHover.link?.url.host).toBe("one.example");
  });

  it("ignores a link that a drag crosses", () => {
    send("keydown");
    send("pointerout", first);
    send("pointerover", second, 1);
    expect(linkHover.link).toBeNull();
  });
});
