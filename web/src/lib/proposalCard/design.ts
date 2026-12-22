/** Fill the HTML that an author wrote for a card. Its marks are the names of the parts:
 *  `{{reason}}`, `{{#risk}}…{{/risk}}`, `{{^risk}}…{{/risk}}` and `<part name="demo"></part>`. */
import { TEMPLATE_MARK, TEMPLATE_PART } from "../../../../server/tickets/logic/proposal_parts/settings.ts";
import { cardValue, numberText, type CardValue, type CardValues, type ImageValue, type ProposalCard, type ProposalPart } from "./layout";

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function plainText(part: ProposalPart, value: CardValue): string {
  if (typeof value === "string") {
    const { text, unit } = numberText(part, value);
    return part.kind === "number" ? [text, unit].filter(Boolean).join(" ") : value;
  }
  if (part.kind === "images") return (value as readonly ImageValue[]).map((image) => image.caption).join(", ");
  return "name" in value ? String(value.name) : "";
}

export type DesignPieces = {
  /** The picture at an address, in a form that a sealed page can show. */
  picture: (address: string) => string;
  /** A part in its standard look, as HTML. */
  part: (part: ProposalPart, value: CardValue) => string;
};
type Scope = { parts: readonly ProposalPart[]; values: CardValues; names: Readonly<Record<string, string>> };

export function fillDesign(html: string, card: Pick<ProposalCard, "structure" | "values">, pieces: DesignPieces): string {
  const fillLeaf = (text: string, { parts, values, names }: Scope): string => {
    const find = (id: string) => parts.find((part) => part.id === id);
    return text
      .split(/(<part\s[^>]*>(?:\s*<\/part>)?)/)
      .map((piece) => {
        const name = [...piece.matchAll(TEMPLATE_PART)][0]?.[1];
        if (name !== undefined) {
          const part = find(name);
          const value = cardValue(values, name);
          return part && value !== undefined ? pieces.part(part, value) : "";
        }
        return piece.replace(TEMPLATE_MARK, (_mark, _sign, id: string) => {
          if (Object.hasOwn(names, id)) return escaped(names[id]!);
          const part = find(id);
          const value = cardValue(values, id);
          return part && value !== undefined ? escaped(plainText(part, value)) : "";
        });
      })
      .join("");
  };
  const fill = (text: string, scope: Scope): string => {
    let done = "";
    let at = 0;
    for (const open of text.matchAll(TEMPLATE_MARK)) {
      const [mark, sign, id] = open as unknown as [string, string, string];
      if (open.index < at || (sign !== "#" && sign !== "^")) continue;
      const from = open.index + mark.length;
      let depth = 1;
      const close = [...text.slice(from).matchAll(TEMPLATE_MARK)].find((inner) => {
        if (inner[2] === id && inner[1]) depth += inner[1] === "/" ? -1 : 1;
        return depth === 0;
      });
      if (!close) continue;
      const inside = text.slice(from, from + close.index);
      done += fillLeaf(text.slice(at, open.index), scope) + section(inside, id, sign === "#", scope);
      at = from + close.index + close[0].length;
    }
    return done + fillLeaf(text.slice(at), scope);
  };
  const section = (inside: string, id: string, filled: boolean, scope: Scope): string => {
    const value = cardValue(scope.values, id);
    const there = value !== undefined || (Object.hasOwn(scope.names, id) && Boolean(scope.names[id]));
    if (filled !== there) return "";
    const part = scope.parts.find((one) => one.id === id);
    const each = (names: Record<string, string>, at: number) =>
      fill(inside, { ...scope, names: { ...scope.names, ...names, number: String(at + 1) } });
    if (!filled || !part || !Array.isArray(value)) return fill(inside, scope);
    if (part.kind === "images")
      return (value as ImageValue[]).map(({ address, caption }, at) => each({ file: pieces.picture(address), caption }, at)).join("");
    if (part.kind === "table")
      return (value as string[][]).map((row, at) => each(Object.fromEntries(part.columns.map((name, cell) => [name, row[cell] ?? ""])), at)).join("");
    if (part.kind === "items")
      return (value as CardValues[]).map((item, at) => fill(inside, { parts: part.parts, values: item, names: { number: String(at + 1) } })).join("");
    return fill(inside, scope);
  };
  return fill(html, { parts: card.structure, values: card.values, names: {} });
}
