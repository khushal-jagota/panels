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
    | { readonly kind: 'file' | 'html' }
  );
export type ItemsPart = PartBase & {
  readonly kind: 'items';
  readonly min?: number;
  readonly max?: number;
  readonly parts: readonly SimplePart[];
};
export type ProposalPart = SimplePart | ItemsPart;
export type ProposalStructure = readonly ProposalPart[];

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
export const HTML_PART_LIMIT_BYTES = 1024 * 1024;
