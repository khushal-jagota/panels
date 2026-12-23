export * from '../shared/workflow.ts';
/** The longest time limit of a command: one day. A Node timer can hold it. */
export const MAX_COMMAND_TIME_LIMIT_SECONDS = 86400;
export const BRIEF_FIELD_ID = 'brief';
export const NEEDS_BRIEF_STAGE_ID = 'needs_brief';
export const RETIRED_PLANNING_WORKER_TYPES: ReadonlySet<string> = new Set([
  'planning-day',
  'planning-midday-check',
  'planning-sprint',
]);
export const RETIRED_WORKER_TYPES: ReadonlySet<string> = new Set([
  ...RETIRED_PLANNING_WORKER_TYPES,
  'personal',
]);
export interface GuidanceFragment {
  target: string;
  text: string;
}
export interface GuidanceConversionReport {
  skill_sha256: string;
  body_sha256: string;
  fragments: GuidanceFragment[];
  preserved_body_bytes: number;
}
