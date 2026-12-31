/**
 * Keep the rendered text nodes unchanged, since text locations, selection copy and restoration
 * address them; replacing them breaks all three.
 */
import { copyToClipboard } from "../clipboard";
import "./codeBlocks.css";
import { COPIED_MARK_MS } from "../copiedMark";

export type CodeTokenKind = "comment" | "string" | "number" | "keyword" | "literal" | "function" | "type" | "inserted" | "deleted";
export type CodeToken = { kind: CodeTokenKind; start: number; end: number };

type Family = "c" | "hash" | "sql" | "json" | "diff";

const C_KEYWORDS = new Set(("abstract as async await break case catch class const continue debugger declare default defer delete do else enum export extends " +
  "final finally fn for func function go goto if impl implements import in instanceof interface internal let loop match mod module move mut namespace new " +
  "override package private protected pub public readonly return satisfies select static struct super switch throw throws trait try type typeof unsafe " +
  "use var void where while with yield guard extension protocol init deinit fileprivate open some any is val fun object when lazy").split(" "));
const HASH_KEYWORDS = new Set(("and as assert async await break case class continue def del do done elif else end esac except export fi finally for from " +
  "function global if import in is lambda local module nonlocal not or pass raise readonly rescue return then unless until while with yield begin ensure " +
  "require self match").split(" "));
const SQL_KEYWORDS = new Set(("add alter and as asc begin between by case check commit conflict constraint create cross default delete desc distinct do drop " +
  "else end exists foreign from full group having if in index inner insert into is join key left like limit match not null offset on or order outer " +
  "over partition primary references replace returning right rollback select set table then transaction trigger union unique update using values " +
  "view virtual when where with without").split(" "));
const LITERALS = new Set(["true", "false", "null", "undefined", "nil", "None", "True", "False", "NaN", "Infinity", "this", "self"]);

const FAMILIES: Record<string, Family> = {};
for (const name of ["js", "jsx", "mjs", "cjs", "javascript", "ts", "tsx", "mts", "typescript", "java", "c", "h", "cpp", "c++", "cc", "hpp", "cs", "csharp",
  "go", "golang", "rust", "rs", "swift", "kotlin", "kt", "scala", "dart", "php", "svelte", "objc", "objective-c", "zig", "groovy", "proto", "protobuf"]) FAMILIES[name] = "c";
for (const name of ["py", "python", "rb", "ruby", "sh", "bash", "zsh", "shell", "console", "shellsession", "fish", "yaml", "yml", "toml", "perl", "pl",
  "r", "dockerfile", "docker", "makefile", "make", "ini", "conf", "nix", "elixir", "ex", "exs", "powershell", "ps1"]) FAMILIES[name] = "hash";
for (const name of ["sql", "sqlite", "postgres", "postgresql", "psql", "mysql"]) FAMILIES[name] = "sql";
for (const name of ["json", "jsonc", "json5", "jsonl", "ndjson"]) FAMILIES[name] = "json";
for (const name of ["diff", "patch"]) FAMILIES[name] = "diff";

const HIGHLIGHT_LIMIT = 60_000;

export function codeLanguage(code: Element | null): string | null {
  if (!code) return null;
  for (const name of Array.from(code.classList)) {
    const match = /^language-([\w+#.-]+)$/.exec(name);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

export function tokenizeCode(text: string, language: string | null): CodeToken[] {
  const family = language === null ? undefined : FAMILIES[language];
  if (family === undefined || text.length > HIGHLIGHT_LIMIT) return [];
  if (family === "diff") return diffTokens(text);
  const tokens: CodeToken[] = [];
  const push = (kind: CodeTokenKind, start: number, end: number) => { if (end > start) tokens.push({ kind, start, end }); };
  const lineEnd = (from: number) => { const at = text.indexOf("\n", from); return at < 0 ? text.length : at; };
  const backtickStrings = language !== null && ["js", "jsx", "mjs", "cjs", "javascript", "ts", "tsx", "mts", "typescript", "go", "golang", "sh", "bash", "zsh", "shell", "svelte"].includes(language);
  const typed = family === "c";
  const keywords = family === "c" ? C_KEYWORDS : family === "hash" ? HASH_KEYWORDS : family === "sql" ? SQL_KEYWORDS : null;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    const previous = i > 0 ? text[i - 1] : "\n";
    if ((family === "c" || family === "json") && ch === "/" && next === "/") { const end = lineEnd(i); push("comment", i, end); i = end; continue; }
    if ((family === "c" || family === "sql" || family === "json") && ch === "/" && next === "*") {
      const close = text.indexOf("*/", i + 2); const end = close < 0 ? text.length : close + 2; push("comment", i, end); i = end; continue;
    }
    if (family === "hash" && ch === "#" && /\s/.test(previous)) { const end = lineEnd(i); push("comment", i, end); i = end; continue; }
    if (family === "sql" && ch === "-" && next === "-") { const end = lineEnd(i); push("comment", i, end); i = end; continue; }
    if (family === "hash" && (ch === '"' || ch === "'") && text.startsWith(ch.repeat(3), i)) {
      const close = text.indexOf(ch.repeat(3), i + 3); const end = close < 0 ? text.length : close + 3; push("string", i, end); i = end; continue;
    }
    if (ch === '"' || (ch === "'" && family !== "json") || (ch === "`" && backtickStrings)) {
      if (ch === "'" && (language === "rust" || language === "rs")) {
        // A Rust quote is a lifetime unless it closes a single character.
        const literal = /^'(?:\\.[^']*|[^\\'\n])'/.exec(text.slice(i, i + 12));
        if (!literal) { i += 1; continue; }
        push("string", i, i + literal[0].length); i += literal[0].length; continue;
      }
      let j = i + 1;
      while (j < text.length && text[j] !== ch && (ch === "`" || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
      const end = Math.min(text.length, j + 1);
      push("string", i, end); i = end; continue;
    }
    if (/[0-9]/.test(ch) && !/[\w$]/.test(previous)) {
      const number = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z]*/.exec(text.slice(i, i + 64));
      const length = number ? number[0].length : 1;
      push("number", i, i + length); i += length; continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[\w$]/.test(text[j])) j += 1;
      const word = text.slice(i, j);
      const member = previous === ".";
      if (family === "json") { if (LITERALS.has(word)) push("literal", i, j); }
      else if (!member && LITERALS.has(word)) push("literal", i, j);
      else if (!member && keywords !== null && keywords.has(family === "sql" ? word.toLowerCase() : word)) push("keyword", i, j);
      else if (family !== "sql" && /^\s*\(/.test(text.slice(j, j + 8))) push("function", i, j);
      else if (typed && /^[A-Z][a-z0-9]\w*$/.test(word)) push("type", i, j);
      i = j; continue;
    }
    i += 1;
  }
  return tokens;
}

function diffTokens(text: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let start = 0;
  for (const line of text.split("\n")) {
    const end = start + line.length;
    if (line.startsWith("+") && !line.startsWith("+++")) tokens.push({ kind: "inserted", start, end });
    else if (line.startsWith("-") && !line.startsWith("---")) tokens.push({ kind: "deleted", start, end });
    else if (line.startsWith("@@")) tokens.push({ kind: "comment", start, end });
    start = end + 1;
  }
  return tokens.filter(token => token.end > token.start);
}

function highlightRegistry(): HighlightRegistry | null {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function" ? CSS.highlights : null;
}

type CodeHighlight = { place: () => void; stop: () => void };

function highlightCode(code: HTMLElement, language: string | null): CodeHighlight | null {
  const registry = highlightRegistry();
  if (registry === null) return null;
  const text = code.textContent ?? "";
  const tokens = tokenizeCode(text, language);
  if (tokens.length === 0) return null;
  const nodes: { node: Text; start: number }[] = [];
  const walker = code.ownerDocument.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push({ node, start: offset }); offset += node.data.length;
  }
  const locate = (at: number, end: boolean): [Text, number] | null => {
    for (let index = 0; index < nodes.length; index++) {
      const { node, start } = nodes[index];
      const limit = start + node.data.length;
      if (end ? at <= limit : at < limit) return [node, at - start];
    }
    return null;
  };
  // A pass over every colored range of the page, so once for each kind and not for each token.
  for (const kind of new Set(tokens.map(token => token.kind))) {
    const highlight = registry.get(`panels-code-${kind}`);
    if (highlight) pruneDetached(highlight);
  }
  const added: { highlight: Highlight; range: Range; from: [Text, number]; to: [Text, number] }[] = [];
  for (const token of tokens) {
    const from = locate(token.start, false);
    const to = locate(token.end, true);
    if (!from || !to) continue;
    const range = code.ownerDocument.createRange();
    const name = `panels-code-${token.kind}`;
    let highlight = registry.get(name);
    if (!highlight) { highlight = new Highlight(); registry.set(name, highlight); }
    added.push({ highlight, range, from, to });
  }
  const place = () => {
    for (const { highlight, range, from, to } of added) {
      range.setStart(...from); range.setEnd(...to);
      highlight.add(range);
    }
  };
  place();
  return { place, stop: () => { for (const { highlight, range } of added) highlight.delete(range); } };
}

function pruneDetached(highlight: Highlight): void {
  if (highlight.size < 2000) return;
  for (const range of [...highlight]) {
    if (range instanceof Range && !range.startContainer.isConnected) highlight.delete(range);
  }
}

const LANGUAGE_NAMES: Record<string, string> = {
  js: "JavaScript", jsx: "JSX", mjs: "JavaScript", cjs: "JavaScript", javascript: "JavaScript",
  ts: "TypeScript", tsx: "TSX", mts: "TypeScript", typescript: "TypeScript",
  go: "Go", golang: "Go", rust: "Rust", rs: "Rust", swift: "Swift", kotlin: "Kotlin", kt: "Kotlin",
  java: "Java", scala: "Scala", dart: "Dart", php: "PHP", c: "C", h: "C", cpp: "C++", "c++": "C++", cc: "C++", hpp: "C++",
  cs: "C#", csharp: "C#", objc: "Objective-C", "objective-c": "Objective-C", zig: "Zig", groovy: "Groovy",
  proto: "Protocol Buffers", protobuf: "Protocol Buffers", svelte: "Svelte", vue: "Vue",
  py: "Python", python: "Python", rb: "Ruby", ruby: "Ruby", perl: "Perl", pl: "Perl", r: "R", lua: "Lua",
  sh: "Shell", bash: "Bash", zsh: "Zsh", shell: "Shell", console: "Shell", shellsession: "Shell", fish: "Fish",
  powershell: "PowerShell", ps1: "PowerShell", elixir: "Elixir", ex: "Elixir", exs: "Elixir", nix: "Nix",
  yaml: "YAML", yml: "YAML", toml: "TOML", ini: "INI", conf: "Config", dockerfile: "Dockerfile", docker: "Dockerfile",
  makefile: "Makefile", make: "Makefile",
  sql: "SQL", sqlite: "SQLite", postgres: "PostgreSQL", postgresql: "PostgreSQL", psql: "PostgreSQL", mysql: "MySQL",
  json: "JSON", jsonc: "JSON", json5: "JSON5", jsonl: "JSON Lines", ndjson: "JSON Lines",
  diff: "Diff", patch: "Diff", html: "HTML", xml: "XML", css: "CSS", scss: "SCSS",
  md: "Markdown", markdown: "Markdown", text: "Text", txt: "Text", plaintext: "Text", graphql: "GraphQL", gql: "GraphQL",
};

/** The page names or colours these. It drops any other word after a fence. */
export const isKnownCodeLanguage = (name: string): boolean => Object.hasOwn(FAMILIES, name) || Object.hasOwn(LANGUAGE_NAMES, name);

export function codeLanguageName(language: string | null): string {
  if (language === null) return "";
  return LANGUAGE_NAMES[language] ?? language;
}

export function codeCopyText(raw: string): string {
  return raw.endsWith("\n") ? raw.slice(0, -1) : raw;
}

const SVG = "http://www.w3.org/2000/svg";
type CopyWords = "Copy" | "Copied" | "Selected";
const COPY_GLYPHS = {
  copy: ["M7 5.5h5A1.5 1.5 0 0 1 13.5 7v5a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 12V7A1.5 1.5 0 0 1 7 5.5Z", "M10.5 3.5v-.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5"],
  check: ["m3.5 8.5 3 3 6-7"],
} as const;

/**
 * Keep the <pre> and every text node inside it: move them into the frame rather than rebuild
 * them. A move of the frame to another parent takes the colours off the text: call `placeColours` after it.
 */
export function presentCodeBlock(pre: HTMLElement): { frame: HTMLElement; placeColours: () => void; stop: () => void } {
  const doc = pre.ownerDocument;
  const code = pre.querySelector<HTMLElement>(":scope > code");
  const language = codeLanguage(code);
  const frame = doc.createElement("div");
  frame.className = "markdown-code";
  frame.dataset.markdownCode = "";
  const head = doc.createElement("div");
  head.className = "markdown-code-head";
  head.dataset.markdownChrome = "";
  const label = doc.createElement("span");
  label.className = "markdown-code-language";
  label.textContent = codeLanguageName(language);
  const copy = doc.createElement("button");
  copy.type = "button";
  copy.className = "button button--ghost markdown-code-copy";
  copy.title = "Copy this code";
  const glyph = doc.createElementNS(SVG, "svg");
  glyph.setAttribute("class", "markdown-code-copy-glyph");
  glyph.setAttribute("viewBox", "0 0 16 16");
  glyph.setAttribute("aria-hidden", "true");
  copy.append(glyph);
  const show = (words: CopyWords) => {
    glyph.replaceChildren(...COPY_GLYPHS[words === "Copied" ? "check" : "copy"].map(d => {
      const path = doc.createElementNS(SVG, "path"); path.setAttribute("d", d); return path;
    }));
    copy.setAttribute("aria-label", words);
  };
  show("Copy");
  head.append(label, copy);
  pre.replaceWith(frame);
  frame.append(head, pre);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const settle = (words: CopyWords) => {
    show(words);
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; show("Copy"); }, COPIED_MARK_MS);
  };
  const onCopy = (): void => {
    const text = codeCopyText((code ?? pre).textContent ?? "");
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    const selectCode = () => {
      const selection = doc.getSelection();
      if (!selection) return;
      const range = doc.createRange(); range.selectNodeContents(code ?? pre);
      selection.removeAllRanges(); selection.addRange(range);
    };
    void copyToClipboard(text, clipboard).then((ok) => {
      if (ok) settle("Copied");
      else { selectCode(); settle("Selected"); }
    });
  };
  copy.addEventListener("click", onCopy);
  const colours = code ? highlightCode(code, language) : null;
  return {
    frame,
    placeColours: () => colours?.place(),
    stop: () => {
      copy.removeEventListener("click", onCopy);
      if (timer !== null) clearTimeout(timer);
      colours?.stop();
    }
  };
}
