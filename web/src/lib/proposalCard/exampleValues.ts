/** What the card of a stage shows while a person edits its parts: the words of the last approved
 *  result, and the sample of `panels structure preview` for each part that this result cannot fill. */
import type { StageExample } from "../../../../server/proposal_editor/contracts.ts";
import { card_values } from "../../../../server/tickets/logic/proposal_parts/card.ts";
import { is_one_text, type ProposalStructure } from "../../../../server/tickets/logic/proposal_parts/contracts.ts";
import { change_references, filed_values } from "../../../../server/tickets/logic/proposal_parts/filing.ts";
import { sample_filing } from "../../../../server/tickets/logic/proposal_parts/sample.ts";
import { cardValue, type CardValues, type ProposalPart } from "./layout";

/** The part that keeps the text of a default stage when it gets its first other part. */
export const SUMMARY = "summary";

const MOST_SAMPLES = 12;

export function sampleValues(full: ProposalStructure, limit = MOST_SAMPLES): CardValues {
  // A package can supply these words. Keep them on one line so they cannot start another sample part.
  const oneLine = (text: string) => text.replace(/[\r\n]+/g, " ");
  // A person can type any number for "At least", and the card draws at each key.
  const few = <Part extends ProposalPart>(part: Part): Part => ({
    ...part,
    ...(part.kind === "choice" ? { options: part.options.map(oneLine) } : {}),
    ...(part.kind === "table" ? { columns: part.columns.map(oneLine) } : {}),
    ...(part.kind === "items" || part.kind === "images" ? {
      min: Math.min(part.min ?? 1, limit), max: Math.min(part.max ?? limit, limit)
    } : {}),
    ...(part.kind === "items" ? { parts: part.parts.map(few) } : {})
  });
  const structure = full.map(few);
  const sample = sample_filing(structure);
  const files = new Map(sample.files);
  const text = change_references(structure, sample.text, {
    html: (html, name) => { files.set(name, html); return name; },
    file: () => null
  });
  const type = (path: string) => (path.endsWith(".svg") ? "image/svg+xml" : path.endsWith(".txt") ? "text/plain" : "text/html");
  return card_values(structure, filed_values(structure, text), {
    text: (value) => value,
    address: (path) => `data:${type(path)},${encodeURIComponent(files.get(path) ?? "")}`,
    byte_count: (path) => files.get(path)?.length ?? 0
  });
}

/** The old value fits: the same kind, and the same columns or the same parts inside. */
function fits(part: ProposalPart, old: ProposalPart | undefined, value: unknown): boolean {
  if (!old || value === undefined || old.kind !== part.kind) return false;
  if (part.kind === "table" && old.kind === "table") return part.columns.join("|") === old.columns.join("|");
  if (part.kind === "choice") return part.options.includes(value as string);
  if (part.kind === "items" && old.kind === "items") {
    const shape = (parts: readonly ProposalPart[]) => parts
      .map((inner) => `${inner.id}:${inner.kind}:${inner.kind === "table" ? inner.columns.join("|") : inner.kind === "choice" ? inner.options.join("|") : ""}`)
      .sort().join("\n");
    return shape(part.parts) === shape(old.parts);
  }
  return true;
}

export function exampleValues(structure: ProposalStructure, example: StageExample | undefined): CardValues {
  const old = new Map(example?.card?.structure.map((part) => [part.id, part]));
  const values: Record<string, CardValues[string]> = sampleValues(structure);
  for (const part of structure) {
    const value = example?.card ? cardValue(example.card.values, part.id) : undefined;
    if (value !== undefined && fits(part, old.get(part.id), value)) values[part.id] = value;
    else if (example?.text && (part.kind === "anything" || (part.kind === "text" && (part.id === SUMMARY || is_one_text(structure))))) values[part.id] = example.text;
  }
  return values;
}
