export class Html { constructor(readonly text: string) {} }
type Value = string | number | boolean | null | undefined | Html | readonly Html[];
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escaped = (text: string) => text.replace(/[&<>"']/g, (mark) => ESCAPES[mark]!);
function print(value: Value): string {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map((part: Html) => part.text).join("");
  return value === null || value === undefined ? "" : escaped(String(value));
}
/** Any stranger can publish a package, so each value is plain text unless it is Html. */
export function html(parts: TemplateStringsArray, ...values: Value[]): Html {
  return new Html(parts.reduce((text, part, index) => text + print(values[index - 1]) + part));
}

const inline = (text: string) => new Html(escaped(text)
  .replace(/\\_/g, "_")
  .replace(/`([^`]+)`/g, "<code>$1</code>")
  .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>"));
export function markdown(source: string): Html {
  const blocks: Html[] = [];
  let paragraph: string[] = [];
  const lists: number[] = [];
  const end_paragraph = () => {
    if (paragraph.length) blocks.push(html`<p>${inline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const close_lists = (left: number) => {
    for (; lists.length > left; lists.pop()) blocks.push(html`</li></ul>`);
  };
  const close_deeper = (deeper: (indent: number) => boolean) => {
    while (lists.length && deeper(lists.at(-1)!)) close_lists(lists.length - 1);
  };
  for (const line of source.split("\n")) {
    const heading = /^#+\s+(.*)/.exec(line);
    const item = /^(\s*)(?:[-*]|\d+\.)\s+(.*)/.exec(line);
    if (!line.trim()) end_paragraph();
    else if (heading) {
      end_paragraph();
      close_lists(0);
      blocks.push(html`<h5>${inline(heading[1]!)}</h5>`);
    } else if (item) {
      end_paragraph();
      const indent = item[1]!.length;
      close_deeper((open) => open > indent);
      if (lists.at(-1) === indent) blocks.push(html`</li>`);
      else {
        blocks.push(html`<ul>`);
        lists.push(indent);
      }
      blocks.push(html`<li>${inline(item[2]!)}`);
    } else {
      if (!paragraph.length) close_deeper((open) => open >= line.search(/\S/));
      paragraph.push(line.trim());
    }
  }
  end_paragraph();
  close_lists(0);
  return html`${blocks}`;
}
