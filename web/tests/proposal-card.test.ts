import { describe, expect, it } from "vitest";
import { cardRows, type CardValues, type ProposalPart } from "../src/lib/proposalCard/layout";
import { fillDesign } from "../src/lib/proposalCard/design";
import { frameLink } from "../src/lib/proposalCard/frame";
import { drop } from "../src/lib/settings/proposalEdits";
import { addShape } from "../src/lib/settings/proposalShapes";

const part = (id: string, kind: string, more = {}) => ({ id, kind, label: id, guidance: "", ...more }) as ProposalPart;
const structure = [
  part("call", "choice", { options: ["Ship", "Hold"] }), part("risk", "text", { optional: true }),
  part("tests", "number", { unit: "%" }), part("late", "number"),
  part("names", "items", { parts: [part("name", "text"), part("note", "text", { optional: true })] })
];
const values: CardValues = { call: "Hold", tests: "98", late: "1200", names: [{ name: "<b>A</b>", note: "{{call}}" }, { name: "B" }] };

// Risk: a value of an agent becomes HTML or a mark of the design, and an empty part shows. The
// server checks the names in a design, and nothing else proves how it is filled.
describe("a card", () => {
  it("fills a design with text only, draws every filled part once, and opens only the links that it may", () => {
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

    // HTML opens only other sites, and a design also the files that its card names.
    const file = "/files/tickets/t_1/artifacts/a.html";
    const refused = ["/files/tickets/t_2/artifacts/a.html", "https://panels.test/#/review", "//panels.test/", "javascript:alert(1)",
      "http://panels.test/#/review", "https://panels.test:8443/", "https://panels.test./#/review", "https://PANELS.test.:1/api/x",
      "data:text/html,x", "panels://x", "/files/../#/review", "/api/tickets/t_1"];
    const site = "https://example.com/a";
    // The card names all of these. Only the file can open.
    const named = new Set([file, site, ...refused.slice(1)]);
    const open = (files: Set<string>) => (href: string) => frameLink(href, { origins: ["https://panels.test"], files })?.kind ?? null;
    expect([site, file].map(open(new Set()))).toEqual(["outside", null]);
    expect([site, file].map(open(named))).toEqual(["outside", "file"]);
    for (const files of [new Set<string>(), named]) expect(refused.map(open(files))).toEqual(refused.map(() => null));
  });
});

// Risk: a person who presses Text on a stage that takes anything gets a card with two parts, and the
// Worker must then write headings.
it("makes a stage Text only, and lets it take anything again", () => {
  const kinds = (kind: "text" | "number") => addShape({}, kind, new Set()).proposal.structure!.map((one) => one.kind);
  expect(kinds("text")).toEqual(["text"]);
  expect(kinds("number")).toEqual(["text", "number"]);
  expect(drop(addShape({}, "text", new Set()).proposal, "text")).toEqual({});
});
