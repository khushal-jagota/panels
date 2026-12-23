import type { LayoutPart, ProposalStructure, StageDesign } from "../../../../server/tickets/logic/proposal_parts/contracts";
import { filing_instructions } from "../../../../server/tickets/logic/proposal_parts/filing";

/** The Worker reads the instructions now and can read every original label in a later result. */
export function proposalText(structure: ProposalStructure, design?: StageDesign): string {
  const labels: string[] = [];
  for (const part of structure) {
    labels.push(`${part.id} — ${part.label}`);
    if (part.kind === "items")
      for (const inner of part.parts) labels.push(`${part.id}.${inner.id} — ${inner.label}`);
  }
  const layout: string[] = [];
  function label(item: LayoutPart) {
    if (typeof item !== "string" && item.label) layout.push(`${item.part} — ${item.label}`);
  }
  if (design && "layout" in design) for (const item of design.layout) {
    if (typeof item !== "string" && "columns" in item) {
      for (const column of item.columns) [column].flat().forEach(label);
    } else if (typeof item !== "string" && "fold" in item) {
      layout.push(item.fold);
      item.parts.forEach(label);
    } else label(item);
  }
  return [filing_instructions(structure), "Part labels\n" + labels.join("\n"),
    ...(layout.length ? ["Card labels\n" + layout.join("\n")] : [])].join("\n\n");
}
