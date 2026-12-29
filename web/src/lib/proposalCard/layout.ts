/** The standard look of a proposal with parts: which part stands where, and in what form.
 *  Nothing here touches the DOM. */
import type {
  CardValue, CardValues, LayoutItem, LayoutPart, ProposalCard, ProposalPart
} from "../../../../server/tickets/logic/proposal_parts/contracts.ts";

export type { CardValue, CardValues, ProposalCard, ProposalPart };
export type ImageValue = { readonly caption: string; readonly address: string; readonly byte_count?: number };
export type FileValue = { readonly address: string; readonly name: string; readonly byte_count: number };

/** JSON restores Object.prototype. An omitted part of an older card can have a name from it. */
export function cardValue(values: CardValues, id: string): CardValue | undefined {
  return Object.hasOwn(values, id) ? values[id] : undefined;
}

export type DrawnPart = {
  part: ProposalPart;
  value: CardValue;
  as: string;
  /** Null when the part stands without one. */
  label: string | null;
  /** The first part, which the reader sees first. */
  lead: boolean;
};
export type CardRow =
  | { kind: "part"; part: DrawnPart }
  | { kind: "facts"; parts: DrawnPart[] }
  | { kind: "columns"; columns: DrawnPart[][] }
  | { kind: "fold"; title: string; parts: DrawnPart[] };

/** A number or a choice. Neighbours share one row. */
export const isFact = (part: ProposalPart) => part.kind === "number" || part.kind === "choice";
const LEADS = ["text", "anything", "choice", "items"];

function arrangement(part: ProposalPart, value: CardValue): string {
  if (part.kind === "images") return (value as readonly ImageValue[]).length === 1 ? "single" : "strip";
  if (part.kind === "items") return part.parts.some((inner) => inner.kind === "images") ? "strip" : "stack";
  return "";
}

type Placed = Exclude<LayoutPart, string>;
const placed = (item: LayoutPart): Placed => (typeof item === "string" ? { part: item } : item);
function* namedParts(items: readonly LayoutItem[]): Iterable<string> {
  for (const item of items)
    if (typeof item === "string") yield item;
    else if ("part" in item) yield item.part;
    else yield* namedParts("columns" in item ? item.columns.flat() : item.parts);
}

/** Parts stand in the order of the layout. The ones that it does not name follow, and a part
 *  without a value takes no place. */
export function cardRows({ structure, design, values }: ProposalCard): CardRow[] {
  const parts = new Map(structure.map((part) => [part.id, part]));
  const order: readonly LayoutItem[] = design && "layout" in design ? design.layout : [];
  const named = new Set(namedParts(order));
  const items = [...order, ...structure.filter((part) => !named.has(part.id)).map((part) => part.id)];
  const onlyImages = structure.filter((part) => part.kind === "images").length === 1;
  let first = true;
  let afterChoice = false;

  const draw = (item: LayoutPart, inside: boolean): DrawnPart | null => {
    const place = placed(item);
    const part = parts.get(place.part);
    const value = part && cardValue(values, part.id);
    if (!part || value === undefined) return null;
    // The text after a leading choice says why, so it leads with it.
    const lead = !inside && ((first && LEADS.includes(part.kind)) || (afterChoice && part.kind === "text"));
    afterChoice = first && !inside && part.kind === "choice";
    first = false;
    const alone = !place.label && (structure.length === 1 ||
      (part.kind === "images" && onlyImages && (value as readonly ImageValue[]).length === 1));
    const label = place.label === false || lead || alone || part.kind === "file" ? null : place.label || part.label;
    return { part, value, as: place.as ?? arrangement(part, value), label, lead };
  };
  const drawAll = (inner: readonly LayoutPart[]) => inner.map((item) => draw(item, true)).filter((part) => part !== null);

  const rows: CardRow[] = [];
  for (const item of items) {
    if (typeof item === "object" && "columns" in item) {
      const columns = item.columns.map((column) => drawAll([column].flat() as LayoutPart[])).filter((column) => column.length);
      if (columns.length) rows.push({ kind: "columns", columns });
      continue;
    }
    if (typeof item === "object" && "fold" in item) {
      const folded = drawAll(item.parts);
      if (folded.length) rows.push({ kind: "fold", title: item.fold, parts: folded });
      continue;
    }
    const part = parts.get(placed(item).part);
    const fact = part && isFact(part) && !(first && part.kind === "choice");
    const drawn = draw(item, Boolean(fact));
    if (!drawn) continue;
    const last = rows.at(-1);
    if (!fact) rows.push({ kind: "part", part: drawn });
    else if (last?.kind === "facts") last.parts.push(drawn);
    else rows.push({ kind: "facts", parts: [drawn] });
  }
  return rows;
}

export type DrawnItem = { images: DrawnPart | null; title: DrawnPart | null; rows: Exclude<CardRow, { kind: "columns" | "fold" }>[] };
/** One of several things of the same sort: its picture, then its first text as the title. */
export function itemRows(parts: readonly ProposalPart[], values: CardValues): DrawnItem {
  const drawn = parts.flatMap((part): DrawnPart[] => {
    const value = cardValue(values, part.id);
    return value === undefined ? [] : [{ part, value, as: part.kind === "images" ? "cover" : "", label: part.kind === "file" ? null : part.label, lead: false }];
  });
  const images = drawn.find(({ part }) => part.kind === "images") ?? null;
  const title = drawn.find(({ part }) => part.kind === "text") ?? null;
  const rows: DrawnItem["rows"] = [];
  for (const part of drawn) {
    if (part === images || part === title) continue;
    const last = rows.at(-1);
    if (!isFact(part.part)) rows.push({ kind: "part", part });
    else if (last?.kind === "facts") last.parts.push(part);
    else rows.push({ kind: "facts", parts: [part] });
  }
  return { images, title, rows };
}

/** "1250.5" with the unit "$" is "$1,250.5". A unit that is a word stands beside the number. */
export function numberText(part: ProposalPart, value: string): { text: string; unit: string } {
  const unit = part.kind === "number" ? part.unit ?? "" : "";
  const sign = /^[$€£¥]$/.test(unit) ? unit : "";
  const [, minus = "", whole = "", rest = ""] = /^([+−-]?)(\d+)(\.\d+)?$/.exec(value) ?? [];
  if (!whole) return { text: value, unit };
  const text = `${minus.replace("-", "−")}${sign}${whole.replace(/\B(?=(\d{3})+$)/g, ",")}${rest}`;
  return unit === "%" ? { text: `${text}%`, unit: "" } : { text, unit: sign ? "" : unit };
}

export type TableForm = {
  /** Columns of numbers stand at the right. */
  numeric: boolean[];
  /** On a narrow card, each row becomes a small block. */
  blocks: boolean;
  /** In a block, short values stand two beside each other. */
  pairs: boolean;
};
const NARROW_CHARACTERS = 46;
export function tableForm(columns: readonly string[], rows: readonly (readonly string[])[]): TableForm {
  const widths = columns.map((name, at) => Math.max(name.length, ...rows.map((row) => row[at]?.length ?? 0)));
  const blocks = columns.length > 2 && widths.reduce((sum, width) => sum + width + 2, 0) > NARROW_CHARACTERS;
  return {
    numeric: columns.map((_, at) => at > 0 && rows.every((row) => !row[at] || /^[\s$€£¥+−–~-]*[\d.,]+\s*\S{0,4}$/.test(row[at]))),
    blocks,
    pairs: blocks && columns.length > 4 && columns.slice(1).every((name) => name.length <= 9) &&
      rows.every((row) => row.slice(1).every((cell) => cell.length <= 14))
  };
}
