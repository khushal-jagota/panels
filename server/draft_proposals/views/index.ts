/** Which saved requests a proposal can show. A new kind of message is one more file here. */
import type { Draft } from '../../connections/drafts/index.ts';
import type { DraftContent, EarlierMessage } from '../../shared/draftProposal.ts';
import { email } from './email.ts';

export interface DraftView<Content extends DraftContent = DraftContent> {
  /** What a person calls it, for example "email". */
  readonly word: string;
  shows(draft: Draft): boolean;
  /** Text says why it cannot be a proposal, in words for the Worker. */
  read(draft: Draft): Content | string;
  /** For the phone, search and notices. */
  plain(content: Content): string;
  /** What this message answers, read from the service. */
  readonly earlier: {
    request(draft: Draft): { tool: string; input: Record<string, unknown> } | null;
    read(answer: unknown): EarlierMessage | null;
  };
}
const VIEWS: readonly DraftView[] = [email];

export const view_of = (draft: Draft): DraftView | null =>
  VIEWS.find((view) => view.shows(draft)) ?? null;
