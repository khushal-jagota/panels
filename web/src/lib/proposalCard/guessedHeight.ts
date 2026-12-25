/** A guess of the height of HTML that did not run yet, so that its place starts near the right size.
 *  A parsed document runs nothing and loads nothing. */
const LINE = 22;
const GAP = 12;
const CHARACTER = 7;
const NOTHING = new Set(["SCRIPT", "STYLE", "TITLE", "TEMPLATE", "DATALIST", "LINK", "META", "HEAD"]);
const INLINE = new Set(["A", "B", "BR", "CODE", "EM", "I", "SMALL", "SPAN", "STRONG", "LABEL"]);
const CONTROL = 34;

const PROPERTIES = ["height", "min-height", "display", "grid-template-columns"];
/** The rules of a style sheet that say something about a height. */
function rulesOf(css: string): { selectors: string; values: Record<string, string> }[] {
  return css.split("}").flatMap((rule) => {
    const [body = "", selectors = ""] = rule.split("{").reverse();
    const values = Object.fromEntries(body.split(";").flatMap((one) => {
      const [name = "", value] = one.split(":", 2);
      return value?.trim() && PROPERTIES.includes(name.trim()) ? [[name.trim(), value]] : [];
    }));
    // `:has` looks at all that stands in an element.
    return Object.keys(values).length && !selectors.includes(":has") ? [{ selectors: selectors.trim(), values }] : [];
  });
}

export function guessedHeight(html: string, width: number): number {
  const page = new DOMParser().parseFromString(html, "text/html");
  let rules = rulesOf([...page.querySelectorAll("style")].map((one) => one.textContent ?? "").join("\n"));
  // Each element is matched with each rule. Above this the guess goes without the styles.
  if (rules.reduce((sum, { selectors }) => sum + selectors.length, 0) * page.body.getElementsByTagName("*").length > 1_000_000) rules = [];
  /** The value that a style of the page gives to this element, by its class, ID or attribute. */
  const styled = (one: Element, property: string): string => {
    const own = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(one.getAttribute("style") ?? "")?.[1];
    if (own) return own;
    let found = "";
    for (const { selectors, values } of rules) {
      const value = values[property];
      if (!value) continue;
      try { if (one.matches(selectors)) found = value; } catch { /* Not a selector, such as a media rule. */ }
    }
    return found;
  };
  const heightOf = (one: Element, room: number): number => {
    if (NOTHING.has(one.tagName)) return 0;
    const fixed = Number.parseFloat(/^\s*[\d.]+px/.exec(styled(one, "height"))?.[0] ?? "");
    if (fixed) return fixed + 10;
    if (["INPUT", "SELECT"].includes(one.tagName)) return CONTROL;
    if (one.tagName === "TEXTAREA") return CONTROL * 2;
    if (["IMG", "SVG", "CANVAS", "VIDEO"].includes(one.tagName.toUpperCase())) return Number(one.getAttribute("height")) || 200;
    const least = Number.parseFloat(styled(one, "min-height")) || (one.tagName === "BUTTON" ? CONTROL : 0);
    const display = styled(one, "display");
    const blocks = [...one.children].filter((child) => !NOTHING.has(child.tagName));
    if (one.tagName === "TR" || display === "flex") return Math.max(least, LINE + 18, ...blocks.map((child) => heightOf(child, room / blocks.length)));
    if (display === "grid" && blocks.length) {
      const cell = Number(/minmax\((\d+)px/.exec(styled(one, "grid-template-columns"))?.[1]);
      const tracks = styled(one, "grid-template-columns").trim().split(/\s+/).filter(Boolean).length || 1;
      const columns = Math.min(blocks.length, cell ? Math.max(1, Math.floor(room / (cell + 8))) : tracks);
      let sum = 0;
      for (let at = 0; at < blocks.length; at += columns)
        sum += Math.max(...blocks.slice(at, at + columns).map((child) => heightOf(child, room / columns))) + 8;
      return Math.max(least, sum - 8);
    }
    let sum = 0;
    let characters = 0;
    const endLine = () => { sum += Math.ceil((characters * CHARACTER) / room) * LINE; characters = 0; };
    for (const child of one.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) characters += child.textContent!.trim().length;
      if (!(child instanceof Element) || NOTHING.has(child.tagName)) continue;
      if (INLINE.has(child.tagName) && styled(child, "display") !== "block" && !child.querySelector("input,select,textarea")) {
        if (child.tagName === "BR") endLine();
        else characters += child.textContent!.trim().length;
        continue;
      }
      endLine();
      sum += heightOf(child, room);
    }
    endLine();
    return Math.max(least, sum) + (/^(P|H\d|TABLE|UL|OL|LABEL|FIGURE)$/.test(one.tagName) ? GAP : 0);
  };
  return Math.max(LINE, Math.round(heightOf(page.body, width)));
}
