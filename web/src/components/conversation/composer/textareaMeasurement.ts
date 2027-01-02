import { calculateComposerTextareaHeight } from "./textareaSizing";

const measurementProperties = [
  "width", "box-sizing", "font-family", "font-size", "font-weight", "font-style",
  "font-stretch", "font-variant", "font-size-adjust", "font-synthesis",
  "font-feature-settings", "font-variation-settings",
  "font-kerning", "font-optical-sizing", "line-height", "letter-spacing", "word-spacing",
  "text-indent", "text-transform", "text-rendering", "text-size-adjust", "tab-size",
  "white-space", "overflow-wrap", "word-break", "hyphens", "line-break",
  "text-align", "direction", "writing-mode", "overflow-x",
  "text-orientation", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
  "scrollbar-width", "scrollbar-gutter", "appearance"
] as const;

export function createComposerTextareaMeasurement(input: HTMLTextAreaElement) {
  let mirror: HTMLTextAreaElement | null = null;
  const copied = new Map<string, string>();
  /** One key press asks twice, before and after the text is written. The second answer is the first. */
  let answer: { text: string; size: ReturnType<typeof calculateComposerTextareaHeight> & { growth: number } } | null = null;

  function ensureMirror(): HTMLTextAreaElement {
    if (mirror !== null) return mirror;
    const node = input.ownerDocument.createElement("textarea");
    node.setAttribute("data-composer-measurement", "");
    node.setAttribute("aria-hidden", "true");
    node.tabIndex = -1;
    node.inert = true;
    node.rows = 1;
    node.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;"
      + "top:0;left:0;display:block;margin:0;min-width:0;max-width:none;"
      + "min-height:0;max-height:none;resize:none;"
      + "transition:none;animation:none;";
    input.after(node);
    mirror = node;
    return node;
  }

  return {
    input,
    measure(style: CSSStyleDeclaration, text: string = input.value) {
      const verticalPadding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
      const verticalBorder = Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.borderBottomWidth);
      const chrome = verticalPadding + verticalBorder;
      const contentBox = style.boxSizing !== "border-box";
      const lineHeight = Number.parseFloat(style.lineHeight);
      if (text === "") {
        const oneLine = calculateComposerTextareaHeight({
          lineHeight, scrollHeight: 0, verticalPadding, verticalBorder
        });
        return { ...oneLine, growth: 0, height: oneLine.height - (contentBox ? chrome : 0) };
      }
      const node = ensureMirror();
      if (node.className !== input.className) { node.className = input.className; answer = null; }
      if (node.wrap !== input.wrap) { node.wrap = input.wrap; answer = null; }
      for (const property of measurementProperties) {
        const value = style.getPropertyValue(property);
        if (copied.get(property) === value) continue;
        copied.set(property, value);
        node.style.setProperty(property, value);
        answer = null;
      }
      if (answer?.text === text) return answer.size;
      // A native textarea counts trailing newlines itself, and a sentinel character would change
      // wrapping at a full line's right edge.
      node.value = text;
      node.style.height = "0px";
      node.style.overflowY = "hidden";
      const calculate = (scrollHeight = node.scrollHeight) => calculateComposerTextareaHeight({
        lineHeight, scrollHeight, verticalPadding, verticalBorder
      });
      const oneLine = calculate(0).height;
      let size = calculate();
      if (size.overflowY === "auto") {
        // A capped textarea gains a scrollbar that narrows its wrap, so its final width is read
        // on the mirror, not the live control.
        node.style.height = `${size.height - (contentBox ? chrome : 0)}px`;
        node.style.overflowY = "auto";
        size = calculate();
      }
      answer = { text, size: { ...size, growth: Math.max(0, size.height - oneLine), height: size.height - (contentBox ? chrome : 0) } };
      // Only for this one update: a font that loads later can change the answer.
      queueMicrotask(() => { answer = null; });
      return answer.size;
    },
    dispose() {
      mirror?.remove();
      mirror = null;
    }
  };
}
