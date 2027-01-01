/** What the screens and the server say to each other about connections. */
export type ConnectionPermission = 'none' | 'changes' | 'custom';
export type ToolChoice = 'allow' | 'ask' | 'off';
export type ToolEffect = 'read' | 'change' | 'delete' | 'unknown';
export type AccountState = 'active' | 'signed_out';
/** How a person connects a service. `service_setup` needs an ID and a secret that the person makes. */
export type ConnectWay = 'sign_in' | 'key' | 'google' | 'github' | 'service_setup';

export interface CatalogService {
  service: string;
  name: string;
  aliases: string[];
  categories: number[];
  /** The place of the icon in the sprite, in pixels. Null shows the first letter. */
  icon: [number, number] | null;
  /** The recommended way first. */
  ways: ConnectWay[];
}
export interface ServiceCatalog {
  categories: string[];
  services: CatalogService[];
  /** The services that a person sees first. */
  suggested: string[];
  /** The categories that the page offers, each with the services that stand first in it. */
  groups: Array<{ name: string; first: string[] }>;
}
/** What one approval lets a script do. */
export type ScriptCovers = 'reading' | 'everything';
export interface ApprovedScript {
  approval_id: string;
  name: string;
  covers: ScriptCovers;
  /** A script of Regular Staff itself. It never asks, so a person can only turn it off. */
  built_in: boolean;
}
export interface DisabledGoogleApi {
  name: string;
  address: string | null;
}
/** What the Mac of an iMessage account allows. Every page shows this one state. */
export interface ConnectedMac {
  machine_id: string;
  /** Null when Regular Staff does not know the Mac any more. */
  name: string | null;
  is_away: boolean;
  /** What macOS allowed at the last look. Null before the first one. */
  access: { disk: boolean; contacts: boolean } | null;
  /** The person pressed "Allow sending". */
  sending: boolean;
  /** Only while macOS waits for a right that the person gave under the old name. */
  allow_again?: AllowAgain;
}
export type MacRight = 'sending' | 'disk' | 'contacts';
/** macOS ties a right to the identifier of a program, so a new identifier loses it. */
export interface AllowAgain {
  /** False: no answer was saved before the change, so these are all that the person can have given. */
  known: boolean;
  /** `closed`: macOS cannot say it while Messages is closed. */
  rights: { right: MacRight; state: 'allowed' | 'missing' | 'closed' }[];
}
/** All that waits for the person on one Mac. */
export interface MacAllowAgain {
  name: string;
  is_away: boolean;
  messages: AllowAgain | null;
  /** The folders that macOS refused to Regular Staff after the change. */
  folders: { name: string; allowed: boolean }[];
}
export interface ConnectionAccount {
  mac?: ConnectedMac;
  unavailable?: boolean;
  google_api?: DisabledGoogleApi;
  account_id: string;
  service: string;
  service_name: string;
  /** The address that the service gives. Null when the service gives none. */
  name: string | null;
  auth_type: string;
  permission: ConnectionPermission;
  /** The scripts that a person approved, and that ask again without the approval. */
  scripts: readonly ApprovedScript[];
  state: AccountState;
  stopped_at: number | null;
  updated_at: number;
  /** Only for the User. It stands after the question before Disconnect. An older home sends none. */
  disconnect_note?: string | null;
}
/** An account that only the home uses, for the cloud computers of Tickets. */
export interface CloudAccount {
  account_id: string;
  service: string;
  service_name: string;
  name: string | null;
  state: AccountState;
  /** An active account cannot be disconnected before this is zero. */
  task_count: number;
  billing_address: string;
}
export interface ConnectionTool {
  tool: string;
  /** What a person reads for the name of the tool. */
  label: string;
  description: string;
  effect: ToolEffect;
  choice: ToolChoice;
  /** Only a read of one named tool brings this. */
  input_schema?: Record<string, unknown>;
}
export interface SetupField {
  key: string;
  label: string;
  input_type: string;
  required: boolean;
  secret: boolean;
  placeholder: string | null;
  description: string | null;
}
/** One step for a person who makes an own ID and secret. A sheet shows its parts in this order. */
export interface SetupStep {
  /** `**` stands around the words that the person sees on the page of the service. */
  text: string;
  page: { label: string; address: string } | null;
  copy: string | null;
  after_copy: string | null;
  /** The boxes of `client_fields` stand here. */
  fields: boolean;
  for_saved_setup?: boolean;
  help: string | null;
}
export interface ServiceSetup {
  service: string;
  key_ways: Array<{ auth_type: 'api_key' | 'custom_credential'; fields: SetupField[] }>;
  client_fields: SetupField[];
  return_address: string;
  steps: SetupStep[];
  /** Why the person cannot make an own ID and secret here. Then there are no steps. */
  setup_problem: string | null;
  /** Accounts whose setup a new account of this service can use. */
  saved_setups: Array<{ account_id: string; name: string | null }>;
}
export interface ConnectStarted {
  attempt_id: string;
  sign_in_url: string;
  /** The person types this on the page at `sign_in_url`. Only GitHub uses it. */
  user_code?: string;
  expires_at: number;
}
export interface ConnectAttempt {
  attempt_id: string;
  state: 'waiting' | 'connected' | 'not_approved' | 'timed_out' | 'failed';
  account_id: string | null;
  /** Why it failed, when the service or its program says so. */
  message?: string;
}
export interface PermissionSnapshot {
  permission: ConnectionPermission;
  /** What a tool without its own choice does under Custom. Null before the first Custom. */
  custom_base: 'none' | 'changes' | null;
  choices: Record<string, ToolChoice>;
}
