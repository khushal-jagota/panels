import { Schema } from 'prosemirror-model';
import { page_definition } from '../page_blocks/index.ts';

export const page_schema = new Schema(page_definition);

/** The text of each page before its first step. All windows must start with the same block. */
export const empty_page = page_schema.node('doc', null, [
  page_schema.node('paragraph', { id: 'start' }),
]);
