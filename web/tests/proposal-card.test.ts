// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardRows, type CardValues, type ProposalCard, type ProposalPart } from "../src/lib/proposalCard/layout";
import { shownAt, withPart, type PartPath } from "../src/lib/proposalCard/partEdit";
import { withEveryPicture, wordsBetweenPictures } from "../src/lib/pictureText";
import { fillDesign } from "../src/lib/proposalCard/design";
import { frameLink, pressedAction } from "../src/lib/proposalCard/frame";
import { drop } from "../src/lib/settings/proposalEdits";
import { addShape } from "../src/lib/settings/proposalShapes";

const part = (id: string, kind: string, more = {}) => ({ id, kind, label: id, guidance: "", ...more }) as ProposalPart;
const structure = [
  part("call", "choice", { options: ["Ship", "Hold"] }), part("risk", "text", { optional: true }),
  part("tests", "number", { unit: "%" }), part("late", "number"),
  part("names", "items", { parts: [part("name", "text"), part("note", "text", { optional: true })] })
];
const values: CardValues = { call: "Hold", tests: "98", late: "1200", names: [{ name: "<b>A</b>", note: "{{call}}" }, { name: "B" }] };

const finishedParts = [
  part("call", "choice", { options: ["Ship", "Hold"] }), part("why", "text"), part("cost", "number", { unit: "$" }),
  part("rows", "table", { columns: ["Name", "Note"] }), part("page", "html"),
  part("flats", "items", { parts: [part("name", "text"), part("rent", "number", { optional: true })] })
];
const editable_text = "=== call\nHold\n=== why\nOne day\n=== cost\n1250\n=== rows\n| Name | Note |\n|---|---|\n| A | x \\| y |\n| B |  |\n" +
  "=== flats\n--- name\nOslo\n--- rent\n9\n=== flats\n--- name\nRome";
const finishedValues: CardValues = { call: "Hold", why: "One day", cost: "1250", rows: [["A", "x | y"], ["B", ""]], page: { address: "/files/tickets/t_1/filed/a/page.html" },
  flats: [{ name: "Oslo", rent: "9" }, { name: "Rome" }] };

const finished: ProposalCard = { structure: finishedParts, design: null, values: finishedValues, edited_at: null };

// Risk: a value of an agent becomes HTML or a mark of the design, and an empty part shows. The
// server checks the names in a design, and nothing else proves how it is filled.
describe("a card", () => {
  it("fills a design with text only, draws every filled part once, opens only the links that it may, starts from Text alone, and takes an edit of one part", () => {
    const design = `{{#risk}}Risk {{risk}}{{/risk}}{{^risk}}No risk{{/risk}} {{late}} {{tests}} <part name="call"></part><part name="risk"></part>` +
      `{{#names}}[{{number}} {{name}}{{#note}}: {{note}}{{/note}}]{{/names}}`;
    const pieces = { picture: (address: string) => address, part: (drawn: ProposalPart) => `(${drawn.id})` };
    expect(fillDesign(design, { structure, values }, pieces)).toBe("No risk 1,200 98% (call)[1 &lt;b&gt;A&lt;/b&gt;: {{call}}][2 B]");

    // Every part that the layout does not name is there too, and no empty one.
    const rows = cardRows({ structure, values, edited_at: null, design: { layout: ["names", { fold: "More", parts: ["risk"] }] } });
    expect(rows.map((row) => row.kind === "part" ? row.part.part.id : row.kind === "facts" ? row.parts.map((fact) => fact.part.id) : row.kind))
      .toEqual(["names", ["call", "tests", "late"]]);

    // After JSON transport a missing optional value must stay absent, even on an old card.
    const old = { structure: [part("constructor", "number", { optional: true })], values: {}, edited_at: null, design: null };
    expect(cardRows(old)).toEqual([]);
    expect(fillDesign("{{^constructor}}Absent{{/constructor}}", old, pieces)).toBe("Absent");

    // HTML opens other sites and pages of the app that only show themselves, and a design also the files that its card names.
    const file = "/files/tickets/t_1/artifacts/a.html";
    const refused = ["/files/tickets/t_2/artifacts/a.html", "//panels.test/", "javascript:alert(1)",
      "http://panels.test/#/review", "https://panels.test:8443/", "https://panels.test./#/review", "https://PANELS.test.:1/api/x",
      "data:text/html,x", "panels://x", "/api/tickets/t_1", "/api/x#/review",
      "#/setup/agents?machine=m_1", "/#//setup/agents?machine=m_1", "https://panels.test/#/setup", "#/nothing", "#/preview?source=ticket&ticket=t_1&path=artifacts/a.html",
      "#/workspace/t_abcd2345?source=ticket&ticket=t_abcd2345&path=artifacts/a.html"];
    const site = "https://example.com/a";
    // The card names all of these. Only the file can open.
    const named = new Set([file, site, ...refused.slice(1)]);
    const open = (files: Set<string>) => (href: string) => frameLink(href, { origins: ["https://panels.test"], files })?.kind ?? null;
    expect([site, file].map(open(new Set()))).toEqual(["outside", null]);
    expect([site, file].map(open(named))).toEqual(["outside", "file"]);
    for (const files of [new Set<string>(), named]) expect(refused.map(open(files))).toEqual(refused.map(() => null));

    const page = (href: string) => frameLink(href, { origins: ["panels://app", "https://panels.test"], files: new Set() });
    expect(["#/workspace/t_1", "/#/workspace/manager/m_1", "https://panels.test/#/settings/usage", "https://panels.test/?updated=1#/review", "#/ticket/t_1"].map(page))
      .toEqual(["#/workspace/t_1", "#/workspace/manager/m_1", "#/settings/usage", "#/review", "#/workspace/t_1"].map((href) => ({ kind: "page", href })));

    // A press on a button of an agent counts only with the saved name, and if the button shows the saved words.
    const saved = [{ name: "reddit", label: "Reddit replies…" }];
    const press = (act: string, words: string) => pressedAction(saved, { act, words, value: "", direct: true, at: { left: 0, top: 0, width: 1, height: 1 } });
    expect(press("reddit", "9:00\n Reddit  REPLIES")).toBe(saved[0]);
    expect([press("reddit", "Show more"), press("reddit", ""), press("delete", "Reddit replies")]).toEqual([null, null, null]);

    // Text on a stage that takes anything stands alone, so the Worker writes no headings.
    const kinds = (kind: "text" | "number") => addShape({}, kind, new Set()).proposal.structure!.map((one) => one.kind);
    expect([kinds("text"), kinds("number")]).toEqual([["text"], ["text", "number"]]);
    expect(drop(addShape({}, "text", new Set()).proposal, "text")).toEqual({});

    // One value of the app decides for the HTML of an agent too, so these files hold no color of their own.
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8") as string;
    const tokens = read("../../assets/tokens.css");
    const names = JSON.parse(read("../src/lib/proposalCard/frameNames.json")) as Record<string, string>;
    const parts = ["frameParts", "fold"].map((name) => read(`../src/lib/proposalCard/${name}.css`)).join("\n");
    expect(parts.replace(/url\("[^"]*"\)/g, "").match(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/gi)).toBeNull();
    const used = [...parts.matchAll(/var\(--([\w-]+)/g)].map(([, name]) => name!).filter((name) => name !== "at");
    expect([...Object.values(names), ...used.map((name) => names[name] ?? `--${name}`)].filter((token) => !tokens.includes(`  ${token}:`))).toEqual([]);

    // Risk: an edit of one part changes another one, or a cell with a line loses its column.
    const edited = (path: PartPath, value: string) => withPart(finished, editable_text, path, value);
    expect(edited(["why"], "Two\n\ndays")).toBe(editable_text.replace("One day", "Two\n\ndays"));
    expect(edited(["rows", 0, 0], "A | C")).toBe(editable_text.replace("| A |", "| A \\| C |"));
    expect(edited(["rows", 1, 1], "z")).toBe(editable_text.replace("| B |  |", "| B | z |"));
    expect(edited(["flats", 1, "name"], "Paris")).toBe(editable_text.replace("Rome", "Paris"));
    expect(edited(["flats", 0, "rent"], "")).toBe(editable_text.replace("rent\n9", "rent\n"));
    expect([["cost"], ["rows", 0, 1], ["flats", 1, "name"], ["flats", 2, "name"]].map((path) => shownAt(finished, path))).toEqual(["$1,250", "x | y", "Rome", ""]);

    // Risk: an edit of the words loses or rewrites a picture that stands in the row beside them.
    const isPicture = (address: string) => address.endsWith(".png");
    const [top, middle, last] = ["![A](<a b.png>)", "![B](b.png \"View\")", "![C](c.png) ![D](d.png)\n\n![E](e.png)\n"];
    const cut = wordsBetweenPictures(`${top}\n\nOne\n\n${middle}\n\nTwo\n${last}`, isPicture);
    expect(cut).toEqual({ before: `${top}\n\n`, words: `One\n\n${middle}\n\nTwo`, after: `\n${last}` });
    expect(wordsBetweenPictures("One\n\n![Page](a.html)", isPicture).words).toBe("One\n\n![Page](a.html)");
    expect(wordsBetweenPictures("One\n\n    ![Code](a.png)", isPicture).after).toBe("");
    expect(withEveryPicture(`New ${middle}`, cut.words, isPicture)).toBe(`New ${middle}`);
    expect(withEveryPicture("New", cut.words, isPicture)).toBe(`New\n\n${middle}`);
  });
});
