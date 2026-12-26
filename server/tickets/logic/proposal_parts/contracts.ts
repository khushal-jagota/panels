/** What a stage says about its proposal, and what one filed proposal holds. */
interface PartBase {
  readonly id: string;
  /** What the reader sees above the part. */
  readonly label: string;
  /** One or two sentences for the agent. */
  readonly guidance: string;
  readonly optional?: boolean;
}
export type SimplePart = PartBase &
  (
    | { readonly kind: 'text'; readonly max_characters?: number }
    | { readonly kind: 'number'; readonly unit?: string }
    | { readonly kind: 'choice'; readonly options: readonly string[] }
    | { readonly kind: 'table'; readonly columns: readonly string[] }
    | { readonly kind: 'images'; readonly min?: number; readonly max?: number }
    | { readonly kind: 'file' | 'html' | 'anything' }
    /** A message that the User sends. It is the last part of its stage. */
    | { readonly kind: 'draft' }
  );
export type ItemsPart = PartBase & {
  readonly kind: 'items';
  readonly min?: number;
  readonly max?: number;
  readonly parts: readonly SimplePart[];
};
export type ProposalPart = SimplePart | ItemsPart;
export type ProposalStructure = readonly ProposalPart[];

/** The shape of a stage that names none. */
export const ANYTHING: ProposalStructure = [
  { id: 'proposal', kind: 'anything', label: 'Proposal', guidance: '' },
];
export const shape_of = (stage: { readonly structure?: readonly unknown[] }): ProposalStructure =>
  (stage.structure as ProposalStructure | undefined) ?? ANYTHING;
/** One text is the whole proposal, so it needs no heading and no merge with the last one. */
export const is_one_text = (structure: ProposalStructure): boolean =>
  structure.length === 1 && ['text', 'anything', 'draft'].includes(structure[0]!.kind);
/** Only the User can approve such a stage, because the approval is the press on Send. */
export const is_draft = (stage: { readonly structure?: readonly unknown[] }): boolean =>
  shape_of(stage).at(-1)!.kind === 'draft';

export type PartValue =
  | string
  | readonly { readonly caption: string; readonly path: string }[]
  | readonly (readonly string[])[]
  | readonly PartValues[];
export interface PartValues {
  readonly [part_id: string]: PartValue;
}

/** One HTML part of a filed text. The text names it, and Panels keeps the HTML beside the text. */
export interface FiledHtml {
  readonly path: string;
  readonly sha256: string;
  readonly byte_count: number;
}
/** One image or file of a filed text. Panels keeps its own copy. */
export interface FiledFile {
  readonly path: string;
  readonly stored_file_id: string;
  readonly media_type: string;
  readonly byte_count: number;
}
/** What the last filing changed, by part. */
export interface FiledParts {
  readonly changed: readonly string[];
  readonly removed: readonly string[];
  readonly kept: readonly string[];
}

/** One part in a layout: its id, or its id with another arrangement or label. */
export type LayoutPart =
  | string
  | {
      readonly part: string;
      readonly as?: 'strip' | 'grid' | 'stack';
      /** False hides the label. */
      readonly label?: string | false;
    };
export type LayoutItem =
  | LayoutPart
  | { readonly columns: readonly (LayoutPart | readonly LayoutPart[])[] }
  | { readonly fold: string; readonly parts: readonly LayoutPart[] };
/** How the card looks. A saved stage names the HTML of its design by its SHA-256. */
export type StageDesign = { readonly layout: readonly LayoutItem[] } | { readonly html: string };
/**
 * The `design` of a stage. With `by`, the Worker designs the card of each proposal, and the look
 * beside it is the one that it filed for this round. `parts` says that the parts are its own too.
 */
export type StageCardDesign =
  StageDesign | ({ readonly by: 'worker'; readonly parts?: 'worker' } & Partial<StageDesign>);
interface DesignedStage {
  readonly structure?: readonly unknown[];
  readonly design?: object;
}
/** How the card looks, or null for the standard look. */
export function design_of({ design }: DesignedStage): StageDesign | null {
  if (!design) return null;
  if ('html' in design) return { html: design.html as string };
  return 'layout' in design ? { layout: design.layout as readonly LayoutItem[] } : null;
}
const author_lets_worker_design = ({ design }: DesignedStage): boolean =>
  !!design && 'by' in design && design.by === 'worker';
const has_no_look = ({ structure, design }: DesignedStage): boolean => !structure && !design;
/** The Worker can bring a card: its author says so, or says nothing about parts and look. */
export const worker_designs = (stage: DesignedStage): boolean =>
  author_lets_worker_design(stage) || has_no_look(stage);
/** The Worker is told to design. Without a word of the author, only for a review by the User. */
export const asks_worker_to_design = (stage: DesignedStage, user_reviews: boolean): boolean =>
  author_lets_worker_design(stage) || (has_no_look(stage) && user_reviews);
/** The stage takes anything, and the Worker brought the parts of its last proposal. */
export const has_worker_parts = ({ design }: DesignedStage): boolean =>
  !!design && 'parts' in design && design.parts === 'worker';
export const DESIGN_LIMIT_BYTES = 100 * 1024;

/** A value on the card. Files and HTML have the address that opens them. */
export type CardValue =
  | string
  | readonly { readonly caption: string; readonly address: string }[]
  | readonly (readonly string[])[]
  | { readonly address: string }
  | { readonly address: string; readonly name: string; readonly byte_count: number }
  | readonly CardValues[];
export interface CardValues {
  readonly [part_id: string]: CardValue;
}
/** All that a card draws, on web and phone. The HTML itself comes from its address. */
export interface ProposalCard {
  readonly structure: ProposalStructure;
  /** Null for the standard look. `html` is an address. */
  readonly design: StageDesign | null;
  readonly values: CardValues;
  /** After an edit, the HTML parts are from before it. */
  readonly edited_at: number | null;
}

/** The card of a result whose text is all of it. The home sends no card for one. */
export const card_of_text = (text: string): ProposalCard => ({
  structure: ANYTHING,
  design: null,
  values: { [ANYTHING[0]!.id]: text },
  edited_at: null,
});
