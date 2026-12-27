import type { Block, PageAction } from '../../shared/pages.ts';

/** Every action on a page, also of headings and in sections, grids and views. */
export function page_actions(page: { blocks: unknown[] } | null): PageAction[] {
  const found: PageAction[] = [];
  const visit = (blocks: Block[]) => {
    for (const block of blocks) {
      if ('actions' in block && block.actions) found.push(...block.actions);
      if ('blocks' in block && block.blocks) visit(block.blocks);
      if ('views' in block && block.views) for (const view of block.views) visit(view.blocks);
    }
  };
  if (page) visit(page.blocks as Block[]);
  return found;
}
