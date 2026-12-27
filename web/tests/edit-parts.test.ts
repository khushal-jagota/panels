import { render } from "svelte/server";
import { expect, it } from "vitest";
import TicketFieldBody from "./fixtures/TicketFieldBodyWithQueryClient.svelte";
import type { ProposalPart } from "../src/lib/proposalCard/layout";

const part = (id: string, kind: string, more = {}) => ({ id, kind, label: id, guidance: "", ...more }) as ProposalPart;
const structure = [
  part("call", "choice", { options: ["Ship", "Hold"] }), part("why", "text"), part("cost", "number", { unit: "$" }),
  part("rows", "table", { columns: ["Name", "Note"] }), part("page", "html"),
  part("flats", "items", { parts: [part("name", "text"), part("rent", "number", { optional: true })] })
];
const editable_text = "=== call\nHold\n=== why\nOne day\n=== cost\n1250\n=== rows\n| Name | Note |\n|---|---|\n| A | x \\| y |\n| B |  |\n" +
  "=== flats\n--- name\nOslo\n--- rent\n9\n=== flats\n--- name\nRome";
const values = { call: "Hold", why: "One day", cost: "1250", rows: [["A", "x | y"], ["B", ""]], page: { address: "/files/tickets/t_1/filed/a/page.html" },
  flats: [{ name: "Oslo", rent: "9" }, { name: "Rome" }] };

// Risk: a finished result with parts opens as its stored text, with the marks of its parts. Gap: no
// other test draws a finished result that a person can edit.
it("edits a finished result with parts in the card, without a button for it", () => {
  const save = async () => undefined;
  const html = render(TicketFieldBody, { props: {
    field: { ticket_id: "t_1", field: "plan", value: "", revision: "1", editable_text, card: { structure, design: null, values, edited_at: null } },
    editable: true, emptyText: "", approvalLabel: "You approved", onSave: save, onSaveParts: save,
    draft: { value: null, error: null, saving: false }
  } }).body;
  expect(html).not.toContain(">Edit<");
  expect(html).toContain("data-markdown-inline-edit");
});
