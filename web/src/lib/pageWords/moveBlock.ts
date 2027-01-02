import type { Node, NodeType } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";

/** A block is a top block of the page, or one line of a list. */
export const isItem = (node: Node): boolean => node.type.name === "listItem" || node.type.name === "taskItem";

/** The innermost block around a place, or null between two top blocks. */
export function blockAround(doc: Node, pos: number): { pos: number; node: Node } | null {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 1; depth--) if (isItem($pos.node(depth))) return { pos: $pos.before(depth), node: $pos.node(depth) };
  return $pos.depth ? { pos: $pos.before(1), node: $pos.node(1) } : null;
}

/** The place of a block, and of its list if no other line stands in it. */
export function wholeBlock(doc: Node, from: number): { from: number; to: number } {
  let $from = doc.resolve(from);
  while ($from.depth && $from.parent.childCount === 1) $from = doc.resolve($from.before());
  return { from: $from.pos, to: $from.pos + $from.nodeAfter!.nodeSize };
}

/** Puts the block at `from` to the place `at`. The cursor goes along. All moves of a block come through here. */
export function moveBlock(state: EditorState, from: number, at: number): Transaction | null {
  const { doc, selection } = state;
  const node = doc.nodeAt(from);
  if (!node || (at >= from && at <= from + node.nodeSize)) return null;
  const list = doc.resolve(from).parent;
  const whole = wholeBlock(doc, from);
  const tr = state.tr.delete(whole.from, whole.to);
  const place = tr.mapping.map(at);
  const $place = tr.doc.resolve(place);
  const fits = (type: NodeType) => $place.parent.canReplaceWith($place.index(), $place.index(), type);
  if (fits(node.type)) tr.insert(place, node);
  else if (isItem(node) && fits(list.type)) tr.insert(place, list.type.create(list.attrs, node));
  else tr.replaceRangeWith(place, place, node);
  if (selection.from >= from && selection.from < from + node.nodeSize)
    tr.doc.descendants((each, pos) => {
      if (each === node) tr.setSelection(TextSelection.near(tr.doc.resolve(pos + Math.max(1, selection.from - from))));
      return each.type.spec.content !== "inline*";
    });
  return tr.scrollIntoView();
}

/** Alt and an arrow: one block up or down. */
export function moveUpOrDown(state: EditorState, way: -1 | 1): Transaction | null {
  const block = blockAround(state.doc, state.selection.from);
  if (!block) return null;
  const $block = state.doc.resolve(block.pos);
  const other = $block.parent.maybeChild($block.index() + way);
  if (!other) return null;
  return moveBlock(state, block.pos, way < 0 ? block.pos - other.nodeSize : block.pos + block.node.nodeSize + other.nodeSize);
}
