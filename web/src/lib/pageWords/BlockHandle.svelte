<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import type { Node } from "@tiptap/pm/model";
  import { NodeSelection } from "@tiptap/pm/state";
  import type { MenuRow } from "./contracts";
  import Icon from "./Icon.svelte";
  import { blockAround, isItem, wholeBlock } from "./moveBlock";
  import SmallMenu from "./SmallMenu.svelte";

  let { editor, area }: { editor: Editor; area: HTMLElement } = $props();

  let over = $state.raw<{ pos: number; top: number } | null>(null);
  let grip = $state<HTMLButtonElement>();
  let isOpen = $state(false);

  function blockAt(y: number): { pos: number; node: Node } | null {
    const { view } = editor;
    const text = view.dom.getBoundingClientRect();
    const found = view.posAtCoords({ left: text.left + text.width / 2, top: y });
    if (!found) return null;
    const atom = found.inside < 0 ? null : view.state.doc.nodeAt(found.inside);
    return atom?.isBlock && atom.isAtom ? { pos: found.inside, node: atom } : blockAround(view.state.doc, found.pos);
  }
  function follow({ clientY, buttons }: PointerEvent): void {
    if (isOpen || buttons) return;
    const block = blockAt(clientY);
    const dom = block && editor.view.nodeDOM(block.pos);
    if (!block || !(dom instanceof HTMLElement)) { over = null; return; }
    const box = dom.getBoundingClientRect();
    if (clientY < box.top - 6 || clientY > box.bottom + 6) { over = null; return; }
    const hasLine = block.node.isTextblock && !block.node.type.spec.code || isItem(block.node);
    const line = hasLine ? editor.view.coordsAtPos(block.pos + (block.node.isTextblock ? 1 : 2)) : null;
    over = { pos: block.pos, top: (line ? (line.top + line.bottom) / 2 - 12 : box.top + 2) - area.getBoundingClientRect().top };
  }
  const leave = () => { if (!isOpen) over = null; };
  $effect(() => {
    area.addEventListener("pointermove", follow);
    area.addEventListener("pointerleave", leave);
    editor.on("update", leave);
    return () => { area.removeEventListener("pointermove", follow); area.removeEventListener("pointerleave", leave); editor.off("update", leave); };
  });

  const nodeHere = () => over && editor.state.doc.nodeAt(over.pos);

  function addBelow(): void {
    const node = nodeHere();
    if (!node || !over) return;
    if (node.isTextblock && !node.content.size) { editor.chain().focus().setTextSelection(over.pos + 1).insertContent("/").run(); return; }
    const at = editor.state.doc.resolve(over.pos + 1).after(1);
    editor.chain().insertContentAt(at, { type: "paragraph" }).focus(at + 1).insertContent("/").run();
  }
  function drag(event: DragEvent): void {
    if (!over || !event.dataTransfer) return;
    const { view } = editor;
    const node = NodeSelection.create(view.state.doc, over.pos);
    view.dispatch(view.state.tr.setSelection(node));
    const { dom, text, slice } = view.serializeForClipboard(node.content());
    event.dataTransfer.clearData();
    event.dataTransfer.setData("text/html", dom.innerHTML);
    event.dataTransfer.setData("text/plain", text);
    event.dataTransfer.effectAllowed = "copyMove";
    const shown = view.nodeDOM(over.pos);
    if (shown instanceof Element) event.dataTransfer.setDragImage(shown, 0, 0);
    // ProseMirror reads `node` too, but its types leave it out.
    view.dragging = { slice, move: true, node } as typeof view.dragging;
  }

  function rows(): MenuRow[] {
    const node = nodeHere();
    if (!node || !over) return [];
    const { pos } = over;
    const hasWords = node.isTextblock || isItem(node);
    const here = () => editor.chain().focus().setTextSelection(pos + (node.isTextblock ? 1 : 2));
    const turns: MenuRow[] = [
      { id: "text", name: "Text", icon: "text", run: () => void (node.isTextblock ? here().setParagraph() : here().liftListItem(node.type.name)).run() },
      { id: "h1", name: "Large heading", icon: "h1", run: () => void here().clearNodes().setHeading({ level: 1 }).run() },
      { id: "h2", name: "Heading", icon: "h2", run: () => void here().clearNodes().setHeading({ level: 2 }).run() },
      { id: "todo", name: "To-do", icon: "todo", run: () => void here().toggleTaskList().run() },
      { id: "bullets", name: "Bullets", icon: "bullets", run: () => void here().toggleBulletList().run() },
      { id: "quote", name: "Quote", icon: "quote", run: () => void here().setBlockquote().run() }
    ];
    return [
      ...hasWords ? turns : [],
      { id: "copy", name: "Copy it below", icon: "copy", line: hasWords, run: () => void editor.view.dispatch(editor.state.tr.insert(pos + node.nodeSize, node)) },
      { id: "delete", name: "Delete", icon: "bin", danger: true, run: () => void editor.chain().focus().deleteRange(wholeBlock(editor.state.doc, pos)).run() }
    ];
  }
</script>

{#if over}
  <div class="block-handle" style:top={`${over.top}px`}>
    <button type="button" class="page-key add" aria-label="Add below" title="Add below" onpointerdown={event => event.preventDefault()} onclick={addBelow}><Icon name="plus" size={14} /></button>
    <button type="button" class="page-key grip" class:held={isOpen} aria-label="Move or change" title="Drag to move, press to change" aria-haspopup="menu" aria-expanded={isOpen} draggable="true"
      bind:this={grip} ondragstart={drag} ondragend={() => (over = null)} onclick={() => (isOpen = !isOpen)}><Icon name="grip" size={14} /></button>
  </div>
{/if}
{#if isOpen && grip}
  <SmallMenu at={grip} rows={rows()} label="This block" onclose={chosen => { isOpen = false; if (!chosen) grip?.focus(); }} />
{/if}

<style>
  .block-handle { position:absolute; z-index:2; left:2px; display:flex; }
  button { display:grid; place-items:center; width:20px; height:24px; padding:0; border:0; border-radius:var(--radius-sm); background:none; color:var(--tone-tertiary); cursor:pointer; }
  .held { background:var(--state-step); color:var(--tone-strong); }
  .grip { cursor:grab; }
  @container page-words (max-width: 432px) { .block-handle { left:0; } .add { display:none; } }
</style>
