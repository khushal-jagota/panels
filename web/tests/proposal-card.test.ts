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
  it("lets HTML open other sites, and only the Panels files that the text names", () => {
    const own = { origins: ["https://panels.test"], links: new Set(["/files/tickets/t_1/artifacts/a.html"]) };
    const open = (href: string) => frameLink(href, own)?.kind ?? null;
    expect(["https://example.com/a", "/files/tickets/t_1/artifacts/a.html"].map(open)).toEqual(["outside", "file"]);
    expect(["/files/tickets/t_2/artifacts/a.html", "https://panels.test/#/review", "javascript:alert(1)", "//panels.test/", "panels://x"].map(open))
      .toEqual([null, null, null, null, null]);
  });
});
