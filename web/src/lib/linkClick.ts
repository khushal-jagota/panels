export type ClickedLink = {
  // Read the href attribute as written, not the property: the app writes hash text, and the
  // property returns a whole URL.
  href: string | null;
  target?: string | null;
};

export type LinkClick = {
  button?: number;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
};

export function isPlainLinkClick(link: ClickedLink, click: LinkClick): boolean {
  if (click.button !== undefined && click.button !== 0) return false;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (link.target) return false;
  return true;
}
