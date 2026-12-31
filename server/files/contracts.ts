export interface ArtifactEntry {
  name: string;
  opens: string | null;
  modified_at: number;
  children: ArtifactEntry[];
}
export type OwnerKind = 'ticket' | 'manager';
export interface CatalogEntry {
  key: string;
  path: string;
  label: string;
  kind: string;
  href: string | null;
  directory: string | null;
  child_count: number;
}
export interface FolderListing {
  rows: CatalogEntry[];
  revision: string;
}
/**
 * The bytes in one part. As base64 in JSON they fit an answer of 1 MiB, the most that machine code
 * relays.
 */
export const FILE_PART_BYTES = 704 * 1024;
/** The query that asks for one part. Its name must not match a query that a page uses. */
export const FILE_PART_QUERY = 'regular_staff_file_part';
/** A home of an earlier version knows only this name. */
const EARLIER_FILE_PART_QUERY = 'panels_file_part';
export const file_part_query = (start: number) => ({
  [FILE_PART_QUERY]: String(start),
  [EARLIER_FILE_PART_QUERY]: String(start),
});
export const file_part_start = (query: Readonly<Record<string, string | undefined>>) =>
  query[FILE_PART_QUERY] ?? query[EARLIER_FILE_PART_QUERY];
export interface FilePart {
  base64: string;
  size: number;
  /** It changes when the file changes, so a reader never joins parts of two versions. */
  version: string;
  /** This HTML runs only in the page of `/files/closed-page.html`. */
  closed?: true;
  films?: FilmLinks;
}
/** Why a part of a Ticket's file is missing. A deleted Ticket has no record. */
export interface MissingTicketFile {
  ticket: { title: string; done_at: number | null } | null;
}
/** What the walking thread gets: count an owner's documents, or list all entries of one folder. */
export type WalkRequest =
  | { walk: 'count'; root: string; ticket: boolean }
  | { walk: 'entries'; root: string; prefix: string };
/** A truncated count is a lower bound. */
export interface DocumentCount {
  files: number;
  truncated?: true;
}

export interface FilmLinks {
  id: string;
  urls: Record<string, string>;
}
