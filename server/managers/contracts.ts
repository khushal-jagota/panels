import type { BackendInstanceId } from '../drivers/core/identity.ts';
import type { AccountLaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import type { NumericJSON } from '../core/http/numeric_json.ts';
import type { Avatar, AvatarColour } from './logic/avatar.ts';
import type { PageDocument as WirePageDocument } from '../shared/pages.ts';
export type ManagerPageDocument = NumericJSON<WirePageDocument>;
export interface ManagerOrderPlacement {
  before?: string;
  after?: string;
}
export interface ManagerOrderEntry {
  id: string;
  title: string;
  settled: boolean;
}
export type ManagerLaunchConfiguration = AccountLaunchConfiguration<BackendInstanceId>;
export interface Manager {
  id: string;
  title: string;
  goal: string;
  recap: string;
  recap_updated_at: number | null;
  recap_requested_at: number | null;
  project_id: string | null;
  project_name: string | null;
  manager_launch_configuration: ManagerLaunchConfiguration;
  settled: boolean;
  archived_at: number | null;
  created_at: number;
  updated_at: number;
  launch_configuration_is_explicit: boolean;
  page: ManagerPageDocument | null;
  page_revision: number;
  manager_agent_key: string;
}
export interface TicketHolder {
  kind: 'chief' | 'manager';
  id: string;
}
export const CHIEF_HOLDER: TicketHolder = { kind: 'chief', id: 'chief' };
export type ManagerTicketFate =
  | { kind: 'move'; to: TicketHolder }
  | {
      kind: 'delete';
      /** The preview that the caller agreed to. Without one, the Tickets of this moment go. */
      confirmation?: string | null;
    };
/** What a delete of the Manager with its Tickets removes, and what it does to work outside it. */
export interface ManagerDeletionPreview {
  title: string;
  open: number;
  done: number;
  blocks: { id: string; title: string }[];
  /** Names these Tickets and blocks. The delete refuses it when they changed. */
  confirmation: string;
}
export interface ManagerRead {
  item: Manager;
}
export interface AvatarEntry {
  avatar: Avatar;
  avatar_default: Avatar;
  colour: AvatarColour;
  colour_default: AvatarColour;
}
export interface ManagerAvatarEntry extends AvatarEntry {
  black_and_white: boolean;
  settled: boolean;
  id: string;
}
export interface AvatarsResponse {
  chief: AvatarEntry;
  managers: ManagerAvatarEntry[];
}
