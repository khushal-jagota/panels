import { isDeepStrictEqual } from 'node:util';
import type { StageDefinition, WorkflowDefinition } from '../worker_types/contracts.ts';
import { render_stage, worker_stage } from '../worker_types/guidance.ts';

/** The stages that stand in files of a Ticket folder. Null: the Worker got them in a message. */
export type StagesInFiles = readonly StageDefinition[] | null;

const stage_path = (id: string): string =>
  `stages/${id.replace(/^needs_/, '').replaceAll('_', '-')}.md`;
const has_file = (stage: StageDefinition): boolean => !stage.is_terminal && !stage.repeats;

export interface ListedFile {
  path: string;
  read_when: string;
  text: string;
}
export function stage_files(
  workflow: WorkflowDefinition,
  stages: readonly StageDefinition[],
): ListedFile[] {
  const in_files = stages.filter(has_file);
  const overview = [
    `# ${workflow.label}`,
    ...(workflow.guidance ? [workflow.guidance.trim()] : []),
    `The stages in order: ${in_files.map((stage) => stage.label).join(', ')}.`,
  ];
  return [
    {
      path: 'stages/all-stages.md',
      read_when: 'At the start',
      text: overview.join('\n\n') + '\n',
    },
    ...in_files.map((stage) => ({
      path: stage_path(stage.id),
      read_when: `At the stage ${stage.label}`,
      text: render_stage(stage).join('\n\n').trimEnd() + '\n',
    })),
  ];
}
/** Where the Worker reads the instructions of this stage. A new round has those of its first. */
export function where_stage_stands(
  workflow: WorkflowDefinition,
  stage_id: string,
  in_files: readonly StageDefinition[],
): string {
  const stage = workflow.stages.find(({ id }) => id === stage_id);
  const first = workflow.stages.find(({ id }) => id === (stage?.repeats ?? stage_id));
  const file = in_files.find(({ id }) => id === first?.id);
  return first && file && isDeepStrictEqual(file, worker_stage(first))
    ? `The instructions of this Stage stand in \`${stage_path(first.id)}\`.`
    : 'The instructions of this Stage changed after you started, so no file has them. Read them with staff ticket show workflow.';
}
