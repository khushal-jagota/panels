import type {
  ProposalStructure,
  StageDesign,
} from '../../tickets/logic/proposal_parts/contracts.ts';
import type { PackageTicketType } from '../contracts.ts';

interface Stage {
  result: string;
  label: string;
  owner: 'worker' | 'user';
  instructions: string;
  structure?: ProposalStructure;
  design?: StageDesign;
}

/** The list service bundles these files too, so they import no server code. */
export function ticket_type(source: {
  worker_type: string;
  label: string;
  line: string;
  default_backend: string;
  guidance: string;
  stages: Stage[];
}): PackageTicketType {
  const { worker_type, label, line, default_backend, guidance, stages } = source;
  return {
    line,
    definition: {
      worker_type,
      label,
      guidance,
      stages: [
        ...stages.map((stage) => ({
          id: `needs_${stage.result}`,
          label: stage.label,
          gating_field: stage.result,
          is_terminal: false,
          ownership_mode: stage.owner,
          instructions: stage.instructions,
          ...(stage.structure && { structure: stage.structure }),
          ...(stage.design && { design: stage.design }),
        })),
        {
          id: 'done',
          label: 'Done',
          gating_field: null,
          is_terminal: true,
          ownership_mode: null,
          instructions: 'Finished.',
        },
      ],
      fields: stages.map((stage) => ({ id: stage.result, label: stage.label })),
      profile: {
        specialist_skill: `panels-worker-${worker_type.replaceAll('_', '-')}`,
        default_backend,
        default_model: '',
        default_reasoning_effort: null,
        toolset_profile: 'default',
      },
    },
  };
}
