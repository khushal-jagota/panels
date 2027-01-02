import { unified } from "unified";
import remarkGfm from "remark-gfm";
import rehypeToRemark from "rehype-remark";
import remarkStringify from "remark-stringify";
import { referenceDefinitionsForRoot } from "./markdownPipeline";
import type { MarkdownTreeNode as HastNode } from "./markdown/contracts";

type MarkdownNode = {
  type: string;
  children?: unknown[];
};

type AtomicPlaceholder = {
  placeholder: string;
  sourceToken: string;
};

const reverseProcessor = unified()
  .use(rehypeToRemark)
  .use(remarkGfm)
  .use(remarkStringify, {
    bullet: "-",
    fences: true,
    listItemIndent: "one",
    rule: "-",
    ruleSpaces: false,
  });

export function serializeMarkdownDomToSource(root: Node): string {
  const placeholders: AtomicPlaceholder[] = [];
  const placeholderBase = unusedPlaceholderBase(root);
  const usedReferenceIdentifiers = collectReferenceIdentifiers(root);
  const hast: HastNode = {
    type: "root",
    children: Array.from(root.childNodes).map((child) =>
      domNodeToHast(child, placeholders, placeholderBase),
    ),
  };
  const mdast = reverseProcessor.runSync(hast as never) as MarkdownNode;
  const referenceDefinitions = (referenceDefinitionsForRoot(root) || []).filter(
    (definition) => usedReferenceIdentifiers.has(definition.identifier),
  );
  if (referenceDefinitions.length > 0) {
    mdast.children = [...(mdast.children || []), ...referenceDefinitions];
  }
  let markdown = String(reverseProcessor.stringify(mdast as never)).trimEnd();
  for (const record of placeholders) {
    markdown = markdown.split(record.placeholder).join(record.sourceToken);
  }
  return markdown;
}

const MARKDOWN_SERIALIZED_ATTRIBUTE_NAMES = [
  "href",
  "src",
  "alt",
  "title",
  "align",
  "type",
  "data-markdown-source-token",
  "data-markdown-reference-identifier",
] as const;

function unusedPlaceholderBase(root: Node): string {
  const serializedInputs = [
    editableText(root.textContent),
    ...collectSerializedAttributeValues(root),
  ];
  let nonce = 0;
  while (true) {
    const base = `PANELSMMATOMICPLACEHOLDER${nonce}BOUNDARY`;
    if (!serializedInputs.some((value) => value.includes(base))) return base;
    nonce += 1;
  }
}

function collectSerializedAttributeValues(root: Node): string[] {
  const values: string[] = [];
  collectSerializedAttributeValuesFromNode(root, values);
  return values;
}

function collectSerializedAttributeValuesFromNode(
  node: Node,
  values: string[],
): void {
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const element = node as HTMLElement;
  for (const name of MARKDOWN_SERIALIZED_ATTRIBUTE_NAMES) {
    const value = element.getAttribute(name);
    if (value !== null) values.push(value);
  }
  for (const child of Array.from(element.childNodes)) {
    collectSerializedAttributeValuesFromNode(child, values);
  }
}

function collectReferenceIdentifiers(root: Node): Set<string> {
  const identifiers = new Set<string>();
  collectReferenceIdentifiersFromNode(root, identifiers);
  return identifiers;
}

function collectReferenceIdentifiersFromNode(
  node: Node,
  identifiers: Set<string>,
): void {
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const element = node as HTMLElement;
  const identifier = element.getAttribute("data-markdown-reference-identifier");
  if (identifier !== null) identifiers.add(identifier);
  for (const child of Array.from(element.childNodes)) {
    collectReferenceIdentifiersFromNode(child, identifiers);
  }
}

function domNodeToHast(
  node: Node,
  placeholders: AtomicPlaceholder[],
  placeholderBase: string,
): HastNode {
  if (node.nodeType === Node.TEXT_NODE)
    return { type: "text", value: editableText(node.textContent) };
  if (node.nodeType !== Node.ELEMENT_NODE) return { type: "text", value: "" };
  const element = node as HTMLElement;
  if (element.hasAttribute("data-markdown-caret-guard")) {
    return { type: "text", value: editableText(element.textContent) };
  }
  if (element.tagName === "CODE" && element.classList.contains("cv-file-ref")) {
    return { type: "text", value: editableText(element.textContent) };
  }
  const sourceToken = element.getAttribute("data-markdown-source-token");
  const preservesSourceToken =
    element.getAttribute("data-markdown-atomic-slot") === "true" ||
    element.tagName === "A" ||
    element.hasAttribute("data-outside-picture") ||
    element.tagName === "IMG";
  if (preservesSourceToken && sourceToken !== null) {
    const placeholder = `${placeholderBase}${placeholders.length}END`;
    placeholders.push({ placeholder, sourceToken });
    return { type: "text", value: placeholder };
  }
  const tagName = element.tagName.toLowerCase();
  return {
    type: "element",
    tagName,
    properties: propertiesFromElement(element),
    children: Array.from(element.childNodes).map((child) =>
      domNodeToHast(child, placeholders, placeholderBase),
    ),
  };
}

function propertiesFromElement(element: HTMLElement): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  if (element.tagName === "CODE") {
    const language = [...element.classList].find((name) =>
      /^language-[\w-]+$/.test(name),
    );
    if (language) properties.className = [language];
  }
  for (const name of ["href", "src", "alt", "title", "align", "type"]) {
    const value = element.getAttribute(name);
    if (value !== null) properties[name] = value;
  }
  for (const name of ["checked", "disabled"]) {
    if (element.hasAttribute(name)) properties[name] = true;
  }
  return properties;
}

function editableText(value: string | null): string {
  return (value || "").replace(/\u200b/g, "").replace(/\u00a0/g, " ");
}
