import { render } from "svelte/server";
import { expect, it } from "vitest";
import TicketFieldBody from "./fixtures/TicketFieldBodyWithQueryClient.svelte";
import { shownAt, withPart, type PartPath } from "../src/lib/proposalCard/partEdit";
import type { CardValues, ProposalCard, ProposalPart } from "../src/lib/proposalCard/layout";

const part = (id: string, kind: string, more = {}) => ({ id, kind, label: id, guidance: "", ...more }) as ProposalPart;
const structure = [
  part("call", "choice", { options: ["Ship", "Hold"] }), part("why", "text"), part("cost", "number", { unit: "$" }),
  part("rows", "table", { columns: ["Name", "Note"] }), part("page", "html"),
  part("flats", "items", { parts: [part("name", "text"), part("rent", "number", { optional: true })] })
];
const editable_text = "=== call\nHold\n=== why\nOne day\n=== cost\n1250\n=== rows\n| Name | Note |\n|---|---|\n| A | x \\| y |\n| B |  |\n" +
  "=== flats\n--- name\nOslo\n--- rent\n9\n=== flats\n--- name\nRome";
const values: CardValues = { call: "Hold", why: "One day", cost: "1250", rows: [["A", "x | y"], ["B", ""]], page: { address: "/files/tickets/t_1/filed/a/page.html" },
  flats: [{ name: "Oslo", rent: "9" }, { name: "Rome" }] };

const card: ProposalCard = { structure, design: null, values, edited_at: null };

// Risk: a finished result with parts opens as its stored text, with the marks of its parts. Gap: no
// other test draws a finished result that a person can edit.
it("edits a finished result with parts in the card, without a button for it", () => {
  const save = async () => undefined;
  const html = render(TicketFieldBody, { props: {
    field: { ticket_id: "t_1", field: "plan", value: "", revision: "1", editable_text, card },
    editable: true, emptyText: "", approvalLabel: "You approved", onSave: save, onSaveParts: save,
    partDraft: () => ({ value: null, error: null, saving: false })
  } }).body;
  expect(html).not.toContain(">Edit<");
  expect(html).toContain("data-markdown-inline-edit");
});

// Risk: an edit of one part changes another one, or a cell with a line loses its column.
it("changes only the part that a person edits", () => {
  const edited = (path: PartPath, value: string) => withPart(card, editable_text, path, value);
  expect(edited(["why"], "Two\n\ndays")).toBe(editable_text.replace("One day", "Two\n\ndays"));
  expect(edited(["rows", 0, 0], "A | C")).toBe(editable_text.replace("| A |", "| A \\| C |"));
  expect(edited(["rows", 1, 1], "z")).toBe(editable_text.replace("| B |  |", "| B | z |"));
  expect(edited(["flats", 1, "name"], "Paris")).toBe(editable_text.replace("Rome", "Paris"));
  expect(edited(["flats", 0, "rent"], "")).toBe(editable_text.replace("rent\n9", "rent\n"));
  expect([["cost"], ["rows", 0, 1], ["flats", 1, "name"], ["flats", 2, "name"]].map((path) => shownAt(card, path))).toEqual(["$1,250", "x | y", "Rome", ""]);
});
