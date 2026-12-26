import type { ProposalPart } from "../../../../server/tickets/logic/proposal_parts/contracts.ts";
import { SUMMARY } from "../proposalCard/exampleValues";
import { htmlOf, insert, listOf, partAt, parentOf, type Side, type StageProposal } from "./proposalEdits";

/* The shapes that a person adds, and the settings of a part. */

export type PartKind = ProposalPart["kind"];
export type PartFields = Readonly<Record<string, unknown>>;
export const KIND_NAMES: Record<PartKind, string> = {
  text: "Text", number: "Number", choice: "Choice", table: "Table", images: "Images", file: "File", html: "HTML", items: "Items", anything: "Anything", draft: "Email"
};
/** The server refuses a part without guidance. The Worker reads these words until a person writes better ones. */
const STARTER_GUIDANCE: Record<PartKind, string> = {
  text: "Write what the reader must know here.",
  number: "Give the number that the reader must know here.",
  choice: "Choose the answer that is true.",
  table: "Give one row for each thing that the reader must compare.",
  images: "Show what the reader must see here.",
  file: "Give the file that the reader must have here.",
  html: "Draw what the reader must see here.",
  items: "Give one item for each thing that the reader must know.",
  anything: "Show what the reader must know here.",
  draft: "Write one email for the User to send."
};
const STARTER_FIELDS: Partial<Record<PartKind, PartFields>> = {
  choice: { options: ["Yes", "No"] },
  table: { columns: ["Name", "Detail"] },
  images: { min: 1, max: 5 },
  items: {
    min: 1, max: 3, parts: [
      { id: "name", kind: "text", label: "Name", guidance: "Write the name of this item.", max_characters: 40 },
      { id: "detail", kind: "text", label: "Detail", guidance: STARTER_GUIDANCE.text }
    ]
  }
};
const summary = { id: SUMMARY, kind: "text", label: "Summary", guidance: STARTER_GUIDANCE.text } as ProposalPart;

export const canAdd = (proposal: StageProposal, kind: PartKind, into: string): boolean => htmlOf(proposal) === null && !(into && (kind === "items" || kind === "anything"));

/** Adds a new part at the end, or beside `target`. `into` names the items that get it. A part does not take the
 *  ID of one that this page removed (`used`): with the same ID it would look like Undo of that removal. */
export function addShape(proposal: StageProposal, kind: PartKind, used: ReadonlySet<string>, into = "", target?: string, side: Side = "after"): { proposal: StageProposal; path: string } {
  // Text alone makes a stage that takes words only. Any other shape stands under the words.
  const start: StageProposal = proposal.structure || kind === "text" ? proposal : { ...proposal, structure: [summary] };
  const taken = new Set(listOf(start, into).map((part) => part.id));
  const pathOf = (name: string) => (into ? `${into}.${name}` : name);
  let id: string = kind;
  for (let number = 2; taken.has(id) || used.has(pathOf(id)); number += 1) id = `${kind}${number}`;
  const part = { id, kind, label: KIND_NAMES[kind], guidance: STARTER_GUIDANCE[kind], ...STARTER_FIELDS[kind] } as ProposalPart;
  const path = pathOf(id);
  return { proposal: insert(start, path, part, target, side), path };
}

const LISTS = [["options", 2, "answers"], ["columns", 1, "columns"]] as const;
const words = (value: unknown): string[] => (value as string[]).map((word) => word.trim()).filter(Boolean);

/** What the person typed, in the form that can be saved. A value that the server refuses goes back to the last good one. */
export function goodFields(part: ProposalPart, typed: PartFields): PartFields {
  const next: Record<string, unknown> = { ...typed };
  const was = part as unknown as PartFields;
  const text = (key: string) => (typeof next[key] === "string" ? next[key].trim() : undefined);
  if ("label" in next) next.label = text("label") || KIND_NAMES[part.kind];
  if ("guidance" in next) next.guidance = text("guidance") || STARTER_GUIDANCE[part.kind];
  if ("unit" in next) next.unit = text("unit") || undefined;
  for (const [key] of LISTS) if (key in next) next[key] = listProblem(key, next[key]) ? was[key] : words(next[key]);
  if (rangeProblem({ ...was, ...next })) { next.min = was.min; next.max = was.max; }
  return next;
}
function listProblem(key: string, value: unknown): string | null {
  const [, least, name] = LISTS.find(([list]) => list === key)!;
  const list = words(value);
  if (list.length < least) return `Give at least ${least === 1 ? "one column" : "two answers"}.`;
  if (new Set(list).size < list.length) return `Two ${name} have the same name.`;
  return list.some((word) => word.includes("|")) ? "A name cannot hold the sign |." : null;
}
const rangeProblem = ({ min, max }: PartFields): string | null =>
  (typeof min === "number" && typeof max === "number" && min > max ? "The first number is more than the second." : null);

/** Why the settings under the cursor cannot be saved, in words for the person. */
export function fieldsProblem(typed: PartFields, part: ProposalPart): string | null {
  for (const [key] of LISTS) if (key in typed) { const problem = listProblem(key, typed[key]); if (problem) return problem; }
  return rangeProblem({ ...(part as unknown as PartFields), ...typed });
}

/** The last part of a list inside items must stay. */
export const canRemove = (proposal: StageProposal, path: string): boolean =>
  partAt(proposal, path) !== undefined && (!parentOf(path) || listOf(proposal, parentOf(path)).length > 1);
