/**
 * Desktop wire mirror of server/screens/contracts.ts, which the standalone desktop build cannot
 * import.
 */
export interface ScreenDescriptor {
  sha256: string;
}

export interface ScreenFile {
  path: string;
  sha256: string;
}

/**
 * Files are sorted by path; the snapshot digest is SHA256 of UTF-8 JSON.stringify with version,
 * then files, each as path then sha256.
 */
export interface ScreenManifest {
  version: 1;
  files: ScreenFile[];
}

export interface ScreenPayload {
  manifest: ScreenManifest;
  files: Record<string, string>;
}

export interface ScreenMeta {
  ios_home_compatibility_level?: unknown;
  screens: ScreenDescriptor | null;
  waiting_screens: ScreenDescriptor | null;
}

export type ScreenFailure =
  | { event: 'did-fail-load'; code: number }
  | { event: 'render-process-gone'; reason: string }
  | { event: 'timeout'; reason: 'regularStaffReady' };

export type ScreenAction = 'select' | 'reload' | 'navigate';

export interface ScreenPresentation {
  root: string;
  appSha: string | null;
  serverUpdate: boolean;
  screenRecovery: 'update' | 'workspace' | null;
}
