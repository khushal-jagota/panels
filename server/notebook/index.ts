/** The one door of the notebook. Nobody outside this folder imports another file of it. */
export type * from './contracts.ts';
export { seed_first_labels } from './first_labels.ts';
export { field_kind, label_kind, list_kind, page_kind, view_kind } from './kinds.ts';
export { notebook } from './reads.ts';
export { notebook_resources, read_notebook, type AskedNotebook } from './questions.ts';
export { list_answers, page_answers } from './answers_for_things.ts';
export { notebook_writer } from './writer.ts';
