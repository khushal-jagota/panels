import type { Attachment } from "svelte/attachments";

export type MenuPoint = { x: number; y: number };

export function pointerAnchor({ x, y }: MenuPoint) {
  return { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
}

/** A nested message or conversation gets first choice, before the page. */
export function contextMenu(scope: string, open: (point: MenuPoint) => void): Attachment<HTMLElement> {
  return (trigger) => {
    const owner = trigger.closest<HTMLElement>(scope);
    if (!owner) return;
    // WebKit can send a MouseEvent without the pointer type after a long press.
    let lastPointer = "";
    function remember(event: PointerEvent) { lastPointer = event.pointerType; }
    function show(event: MouseEvent) {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if (((event as PointerEvent).pointerType ?? lastPointer) === "touch") return;
      if (event.target.closest("a[href], input, textarea, [contenteditable], [popover], dialog, [role=menu]")) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.containsNode(event.target, true)) return;
      event.preventDefault();
      open({ x: event.clientX, y: event.clientY });
    }
    owner.addEventListener("pointerdown", remember, true);
    owner.addEventListener("contextmenu", show);
    return () => {
      owner.removeEventListener("pointerdown", remember, true);
      owner.removeEventListener("contextmenu", show);
    };
  };
}
