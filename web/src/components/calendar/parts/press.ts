/** A button that acts when it goes down, and not when it comes up. The keyboard still sends a click. */
export const press = (act: () => void) => (node: HTMLElement) => {
  const down = (event: PointerEvent) => { if (event.button === 0 && !(node as HTMLButtonElement).disabled) act(); };
  // What the press opens takes the focus, so the button does not.
  const hold = (event: MouseEvent) => { event.preventDefault(); const field = document.activeElement; if (field instanceof HTMLInputElement && !node.contains(field)) field.blur(); };
  const click = (event: MouseEvent) => { if (event.detail === 0) act(); };
  node.addEventListener("pointerdown", down); node.addEventListener("mousedown", hold); node.addEventListener("click", click);
  return () => { node.removeEventListener("pointerdown", down); node.removeEventListener("mousedown", hold); node.removeEventListener("click", click); };
};
