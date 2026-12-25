/**
 * How the shared engine puts an agent in the machine account when a person has none
 * (`conversation/snapshot/bundled.ts`). Plain data. `DriverManifest.install` is about packaging.
 * No entry names a version: an install takes the vendor's current one, and so does an update.
 */
export type AccountInstall = NpmAccountInstall | ArchiveAccountInstall | ScriptAccountInstall;

interface AccountInstallBase {
  /**
   * The one place, below the account home, where the vendor's own installer puts the command and
   * PATH can miss it. A copy found there is the person's and wins over the engine's.
   */
  readonly vendor_path?: string;
  /** Commands the install needs on the machine. A missing one is named to the person. */
  readonly needs?: readonly string[];
}
/** npm checks the published SHA-512 of every package it unpacks. */
export interface NpmAccountInstall extends AccountInstallBase {
  readonly kind: 'npm';
  readonly package: string;
  /** Packages that ended in favor of this one. An update moves the engine's own copy over. */
  readonly ended_packages?: readonly string[];
  /** The package does not run until its own install script ran. No other package's script runs. */
  readonly runs_own_script?: boolean;
  /** It is only this package and its one program for the machine, so its whole size is known. */
  readonly tells_progress?: boolean;
}
export type AccountInstallPlatform = 'linux-x64' | 'darwin-arm64';
/**
 * An archive the engine downloads, checks and unpacks: TAR, or ZIP on a Mac. In `archive` and `checksum`,
 * `{version}` and `{platform}` stand for the version read and the vendor's platform name.
 */
export interface ArchiveAccountInstall extends AccountInstallBase {
  readonly kind: 'archive';
  /**
   * The vendor's text that names the current version. Group 1 of `pattern` is the version.
   * With `from`, the text is the address that `address` redirects to, not what it holds.
   */
  readonly version: {
    readonly address: string;
    readonly pattern: RegExp;
    readonly from?: 'final_address';
  };
  readonly platforms: Readonly<Record<AccountInstallPlatform, string>>;
  readonly archive: string;
  /** Lines of `<sha256>  <file name>`. No line for the archive: the install stops. */
  readonly checksum: string;
  /** The program inside the archive. `{name}` stands for the archive's file name without its ending. */
  readonly program: string;
}
/**
 * The vendor's install script. It runs with the new folder as its home, so it cannot reach the
 * person's shell files, settings or commands. The script itself checks what it downloads.
 */
export interface ScriptAccountInstall extends AccountInstallBase {
  readonly kind: 'script';
  readonly address: string;
  readonly arguments?: readonly string[];
  readonly environment?: Readonly<Record<string, string>>;
  /** Where the script leaves the command, below the home it was given. */
  readonly program: string;
}
/** Tells the agent from another program with the same name. */
export interface ProgramCheck {
  readonly arguments: readonly string[];
  /** Matches the output of the right program. */
  readonly pattern: RegExp;
}
