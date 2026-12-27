/** One changed part of a finished result, in the text that the server keeps for all of them. */
import { join_item, join_parts, split_item, split_parts } from "../../../../server/tickets/logic/proposal_parts/text.ts";
import { cardValue, numberText, type CardValue, type CardValues, type ProposalCard, type ProposalPart } from "./layout";

/** A part, then the number of an item and its part. A table goes on with a row and a column. */
export type PartPath = readonly (string | number)[];

function valueAt(values: CardValues, path: PartPath): string {
  let value: CardValue | undefined = cardValue(values, String(path[0]));
  for (const step of path.slice(1)) value = value && cardValue(value as unknown as CardValues, String(step));
  return typeof value === "string" ? value : "";
}

function partAt(structure: readonly ProposalPart[], path: PartPath): ProposalPart {
  const part = structure.find(({ id }) => id === path[0])!;
  return part.kind === "items" ? part.parts.find(({ id }) => id === path[2])! : part;
}

/** The words that the card shows at a path. */
export function shownAt({ structure, values }: ProposalCard, path: PartPath): string {
  const part = partAt(structure, path), value = valueAt(values, path);
  return part.kind === "number" ? numberText(part, value).text : value;
}

/** The first two lines of a table are its head. */
function withRow(table: string, row: number, cells: readonly string[]): string {
  let at = -2;
  return table.split("\n").map((line) => {
    if (!line.trim().startsWith("|") || at++ !== row) return line;
    return `| ${cells.map((cell) => cell.replace(/\\?\n/g, " ").replaceAll("|", "\\|")).join(" | ")} |`;
  }).join("\n");
}

/** The whole text with a new value at the path. Every other part stays to the letter. */
export function withPart({ structure, values }: ProposalCard, text: string, path: PartPath, value: string): string {
  const { blocks } = split_parts(structure, text);
  const part = partAt(structure, path);
  const change = (body: string): string => {
    if (part.kind !== "table") return value;
    const [row, column] = path.slice(-2);
    return withRow(body, Number(row), part.columns.map((_, index) => index === column ? value : valueAt(values, [...path.slice(0, -1), index])));
  };
  const bodies = [...blocks.get(String(path[0]))!];
  const items = structure.find(({ id }) => id === path[0])!;
  if (items.kind === "items") {
    const at = Number(path[1]);
    const item = split_item(items, bodies[at]!).blocks;
    bodies[at] = join_item(items, item.set(part.id, [change(item.get(part.id)![0]!)]));
  } else bodies[0] = change(bodies[0]!);
  return join_parts(structure, blocks.set(items.id, bodies));
}
