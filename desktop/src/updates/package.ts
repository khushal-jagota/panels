import type { VerifiedDesktopUpdate } from './contracts';

export { DesktopReleaseSource, prepareNativeInstall } from './mac_package';

export interface PackageUpdater {
  /** What the person must give at the install. Such an update starts only when the person presses Update. */
  needs?: string;
  // A metadata-only check needs its own source while a download is in progress.
  source(): {
    latest(signal?: AbortSignal): Promise<{ version: string; listedSha512?: string } | null>;
    prepare(): Promise<VerifiedDesktopUpdate>;
  };
  install(candidate: VerifiedDesktopUpdate): Promise<void>;
  restart(): void;
}
