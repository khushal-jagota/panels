import type { Avatar, AvatarColour } from '../managers/logic/avatar.ts';

export interface PackageInstruction {
  title: string;
  path: string;
  text: string;
}
export interface PackageWorkerType {
  worker_type: string;
  label: string;
  profile: { specialist_skill: string } & Record<string, unknown>;
  stages: Record<string, unknown>[];
  [part: string]: unknown;
}
export interface PackageTicketType {
  line: string;
  definition: PackageWorkerType;
}
export interface PackageConnection {
  name: string;
  purpose: string;
  optional: boolean;
  services: string[];
}
export interface PackageScript {
  /** Kept only in the local draft. */
  omitted?: boolean;
  name: string;
  description: string;
  source: string;
  schedule:
    | { every_minutes: number }
    | ({ times: string[] } & import('../schedules/contracts.ts').Timing['repeat']);
  reads: { connection: string; services: string[] }[];
}
export interface PackageText {
  connections?: PackageConnection[];
  scripts?: PackageScript[];
  title: string;
  line: string;
  how_it_works: string;
  responsible_for: string;
  instructions: PackageInstruction[];
  questions: string[];
  ticket_types: PackageTicketType[];
}
export interface Package extends PackageText {
  avatar: Avatar;
  colour: AvatarColour;
}
export interface PackageSummary {
  title: string;
  line: string;
  avatar: { character: string; eyes: string };
  colour: string;
  ticket_types: string[];
}
export interface ListedPackage extends PackageSummary {
  id: string;
  official: boolean;
}
export interface OfficialPackage {
  id: string;
  package: Package;
}
export interface PackageHere {
  added_manager_id: string | null;
  author_manager_id: string | null;
}
export interface PackageListResponse {
  list_enabled: boolean;
  packages: (ListedPackage & PackageHere)[];
  list_error: string | null;
}
export interface PackageResponse extends PackageHere {
  id: string;
  official: boolean;
  /** Add sends it back, so that it installs what the person read. */
  content_hash: string;
  package: Package;
}
export interface ManagerPackageResponse {
  list_enabled: boolean;
  draft: Package | null;
  draft_revision: number;
  published: { id: string; revision: number; published_at: number } | null;
}

export interface ManagerSetup {
  done: boolean;
  jobs: Array<
    PackageConnection & {
      asked: boolean;
      declined: boolean;
      selected: {
        account_id: string;
        service: string;
        service_name: string;
        name: string | null;
        state: 'active' | 'signed_out';
      } | null;
    }
  >;
  scripts: Array<
    Pick<
      import('../watches/contracts.ts').WatchSummary,
      'name' | 'id' | 'on' | 'hired' | 'timing' | 'every_seconds'
    > & { text: string }
  >;
}
