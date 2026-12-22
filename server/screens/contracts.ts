export interface ScreenDescriptor {
  sha256: string;
}

export interface ScreenFile {
  path: string;
  sha256: string;
}

/**
 * Files are sorted by path; the digest is SHA256 of UTF-8 JSON.stringify of version then files,
 * each as path then sha256.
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
  screens: ScreenDescriptor | null;
  waiting_screens: ScreenDescriptor | null;
}
