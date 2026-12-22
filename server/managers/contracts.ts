import type { BackendInstanceId } from '../drivers/core/identity.ts';
import type { LaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import type { NumericJSON } from '../core/http/numeric_json.ts';
import type { Avatar, AvatarColour } from './logic/avatar.ts';
import type { PageDocument as WirePageDocument } from '../../web/src/lib/pageKit/contracts.ts';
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
/** Route-required Manager contracts. Manager CRUD remains with the Manager area. */
export type ManagerLaunchConfiguration = LaunchConfiguration<BackendInstanceId>;
export interface Manager {
  id: string;
  title: string;
  goal: string;
  recap: string;
  recap_updated_at: number | null;
  project_id: string;
  project_name: string;
  manager_launch_configuration: ManagerLaunchConfiguration;
  settled: boolean;
  /** Set while the Manager is archived. An archived Manager is also settled. */
  archived_at: number | null;
  created_at: number;
  updated_at: number;
  launch_configuration_is_explicit: boolean;
  page: ManagerPageDocument | null;
  page_revision: number;
  manager_agent_key: string;
}
/** The Boss or a Manager, as the holder that Tickets and measure sources go to. */
export interface TicketHolder {
  kind: 'chief' | 'manager';
  id: string;
}
export const CHIEF_HOLDER: TicketHolder = { kind: 'chief', id: 'chief' };
/** What happens to a Manager's Tickets when it goes: they move to one holder, or go with it. */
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
/** One avatar as `GET /api/avatars` reports it. `avatar` is the choice, or the default without one. */
export interface AvatarEntry {
  avatar: Avatar;
  avatar_default: Avatar;
  colour: AvatarColour;
  colour_default: AvatarColour;
}
export interface ManagerAvatarEntry extends AvatarEntry {
  settled: boolean;
  id: string;
}
/** `GET /api/avatars`: every Manager, settled ones too, in sidebar order. */
export interface AvatarsResponse {
  chief: AvatarEntry;
  managers: ManagerAvatarEntry[];
}
