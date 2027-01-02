/** The one door of the notebook. Nobody outside this folder imports another file of it. */
export type * from './contracts.ts';
export { seed_first_labels } from './first_labels.ts';
export { field_kind, label_kind, page_kind } from './kinds.ts';
export { notebook } from './reads.ts';
export { notebook_resources, read_notebook } from './questions.ts';
export { page_answers } from './answers_for_things.ts';
export { notebook_writer } from './writer.ts';
