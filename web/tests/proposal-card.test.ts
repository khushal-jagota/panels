import { describe, expect, it } from "vitest";
import { cardRows, type CardValues, type ProposalPart } from "../src/lib/proposalCard/layout";
import { fillDesign } from "../src/lib/proposalCard/design";
import { frameLink } from "../src/lib/proposalCard/frame";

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
  it("fills a design with text only, once for each item, and without empty parts", () => {
    const design = `{{#risk}}Risk {{risk}}{{/risk}}{{^risk}}No risk{{/risk}} {{late}} {{tests}} <part name="call"></part><part name="risk"></part>` +
      `{{#names}}[{{number}} {{name}}{{#note}}: {{note}}{{/note}}]{{/names}}`;
    const pieces = { picture: (address: string) => address, part: (drawn: ProposalPart) => `(${drawn.id})` };
    expect(fillDesign(design, { structure, values }, pieces)).toBe("No risk 1,200 98% (call)[1 &lt;b&gt;A&lt;/b&gt;: {{call}}][2 B]");
  });

  it("draws every part that the layout does not name, and no empty one", () => {
    const rows = cardRows({ structure, values, edited_at: null, design: { layout: ["names", { fold: "More", parts: ["risk"] }] } });
    expect(rows.map((row) => row.kind === "part" ? row.part.part.id : row.kind === "facts" ? row.parts.map((fact) => fact.part.id) : row.kind))
      .toEqual(["names", ["call", "tests", "late"]]);
  });

  // Risk: HTML of an agent opens a page of Panels, where a press could act for the person.
  it("lets HTML open only other sites, and a design also the files that its card names", () => {
    const file = "/files/tickets/t_1/artifacts/a.html";
    const refused = ["/files/tickets/t_2/artifacts/a.html", "https://panels.test/#/review", "//panels.test/", "javascript:alert(1)",
      "data:text/html,x", "panels://x", "/files/../#/review", "/api/tickets/t_1"];
    const site = "https://example.com/a";
    // The card names all of these. Only the file can open.
    const design = new Set([file, site, ...refused.slice(1)]);
    const open = (files: Set<string>) => (href: string) => frameLink(href, { origins: ["https://panels.test"], files })?.kind ?? null;
    expect([site, file].map(open(new Set()))).toEqual(["outside", null]);
    expect([site, file].map(open(design))).toEqual(["outside", "file"]);
    for (const files of [new Set<string>(), design]) expect(refused.map(open(files))).toEqual(refused.map(() => null));
  });
});
