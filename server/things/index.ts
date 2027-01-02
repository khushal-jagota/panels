/** The one door of Things. Nobody outside this folder imports another file of it. */
export type * from './contracts.ts';
export { Things, type ThingParts } from './things.ts';
export { becomes_one } from './ids/merges.ts';
