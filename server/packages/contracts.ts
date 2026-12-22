/** A package is a ready Manager for one kind of work, as text that another home can add. */
import type { Avatar, ManagerColour } from '../managers/logic/avatar.ts';

export interface PackageInstruction {
  title: string;
  /** Where the text goes in the home of the new Manager: `rules/NAME.md` or `howto/NAME.md`. */
  path: string;
  text: string;
}
/** The whole record of a Worker type, as `panels worker-type show` prints it. */
export interface PackageWorkerType {
  worker_type: string;
  label: string;
  profile: { specialist_skill: string } & Record<string, unknown>;
  stages: Record<string, unknown>[];
  [part: string]: unknown;
}
export interface PackageTicketType {
  /** What this type of Ticket does, in one line. */
  line: string;
  definition: PackageWorkerType;
}
/** The words of a package. The Manager writes them. */
export interface PackageText {
  title: string;
  line: string;
  how_it_works: string;
  responsible_for: string;
  goal: string;
  instructions: PackageInstruction[];
  questions: string[];
  ticket_types: PackageTicketType[];
}
export interface Package extends PackageText {
  avatar: Avatar;
  colour: ManagerColour;
}
/** What a card and the search need. */
export interface PackageSummary {
  title: string;
  line: string;
  avatar: { character: string; eyes: string };
  colour: string;
  ticket_types: string[];
}
export interface ListedPackage extends PackageSummary {
  id: string;
  /** Only Panels sets this mark. */
  official: boolean;
}
export interface OfficialPackage {
  id: string;
  package: Package;
}
/** How this home knows a package. */
export interface PackageHere {
  /** The Manager that came from it and is not archived. */
  added_manager_id: string | null;
  /** The Manager that published it from this home. */
  author_manager_id: string | null;
}
export interface PackageListResponse {
  packages: (ListedPackage & PackageHere)[];
  /** Why the packages of other people are missing. The official ones are always here. */
  list_error: string | null;
}
export interface PackageResponse extends PackageHere {
  id: string;
  official: boolean;
  package: Package;
}
/** The draft of an author, and what other people can already see. */
export interface ManagerPackageResponse {
  draft: Package | null;
  draft_revision: number;
  published: { id: string; revision: number; published_at: number } | null;
}
