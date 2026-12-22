/** Marks a part that scrolls with `has-more` while more of it is below. */
export function fadesWhileMore(node: HTMLElement) {
  const read = () => node.classList.toggle("has-more", node.scrollHeight - node.clientHeight - node.scrollTop > 12);
  const sizes = new ResizeObserver(read);
  const watch = () => { sizes.disconnect(); sizes.observe(node); for (const child of node.children) sizes.observe(child); read(); };
  const children = new MutationObserver(watch);
  children.observe(node, { childList: true });
  node.addEventListener("scroll", read, { passive: true });
  watch();
  return { destroy() { sizes.disconnect(); children.disconnect(); } };
}
