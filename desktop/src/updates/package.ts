import type { VerifiedDesktopUpdate } from './contracts';

export { DesktopReleaseSource, prepareNativeInstall } from './mac_package';

export interface PackageUpdater {
  // A metadata-only check needs its own source while a download is in progress.
  source(): {
    latest(signal?: AbortSignal): Promise<{ version: string; listedSha512?: string } | null>;
    prepare(): Promise<VerifiedDesktopUpdate>;
  };
  install(candidate: VerifiedDesktopUpdate): Promise<void>;
  restart(): void;
}
