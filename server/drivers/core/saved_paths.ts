/** What the program of a driver saved about a folder of ours. The folder gets another path. */
export interface FolderChange {
  readonly from: string;
  readonly to: string;
}
export interface DriverSavedPaths {
  /** Text files in the home folder of the account. They can hold keys, so nobody copies them. */
  readonly account_files: readonly string[];
  /** For the first account and for each added one. */
  readonly in_login: {
    /** For the report, after "Some old paths are still in". */
    readonly what: string;
    change(login: string, changes: readonly FolderChange[]): void;
  };
  /** The entries in the keychain of a Mac that have their name from the path of the login folder. */
  keychain_entries?(login: string): readonly string[];
}
