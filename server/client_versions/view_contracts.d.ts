export type ClientKind = 'ios' | 'desktop' | 'browser' | 'machine' | 'cli';
export interface ClientIdentity {
  kind: ClientKind;
  device_id: string;
  version: string;
  /** What the Devices list calls this installation, such as "iPhone 15 Pro". */
  name?: string;
  /** Absent in apps from before the scheme `regularstaff`. */
  address_scheme?: 'regularstaff' | 'panels';
  build?: number;
  bridge_version?: number;
  protocol_version?: number;
  outbox_format?: number;
  failure_records_version?: number;
  /** The app puts the page of an agent that asks first in the frame that closes it. */
  closed_pages?: number;
  /** Request links to the saved copies of live pages in messages. */
  page_links?: number;
}
export interface ClientCompatibility {
  ios: { minimum_build: number };
  desktop_shell: { minimum_bridge_version: number };
  machine: { minimum_protocol_version: number; maximum_protocol_version: number };
  outbox_format: number;
}
/** Optional installed publication facts. Publication and installation own their source. */
export interface ReleaseParts {
  server: { app_sha: string; artifact_digest: string };
  screens: { sha256: string };
  machines: Record<string, { archive_sha256: string; build_id: string | null }>;
}
export interface ClientVersionMeta {
  compatibility: ClientCompatibility;
  release_number?: number;
  parts?: ReleaseParts;
}
