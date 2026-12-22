import type {
  ProposalCard,
  ProposalStructure,
  StageDesign,
} from '../tickets/logic/proposal_parts/contracts.ts';

/** The parts of a stage's proposal and the look of its card. */
export interface StageProposal {
  readonly structure?: ProposalStructure;
  readonly design?: StageDesign;
}
export type ProposalMessageState =
  /** The Boss has it, or it waits for The Boss. */
  | 'waiting'
  | 'answered'
  /** The turn of The Boss ended without an answer here. An answer can still come. */
  | 'no_answer'
  /** It never reached The Boss. */
  | 'not_sent';
export interface ProposalMessage {
  readonly message_id: string;
  readonly stage: string;
  readonly words: string;
  readonly sent_at: number;
  readonly state: ProposalMessageState;
  readonly answer: string | null;
  readonly answered_at: number | null;
  /** Null for an answer that changed nothing. */
  readonly change: { readonly before: StageProposal; readonly after: StageProposal } | null;
}
/** The last approved result of a stage: its parts, or the text of a result without parts. */
export interface StageExample {
  readonly card: ProposalCard | null;
  readonly text: string | null;
}
/** Where a message from the proposal editor was typed. */
export interface ProposalStage {
  readonly worker_type: string;
  readonly stage: string;
}
