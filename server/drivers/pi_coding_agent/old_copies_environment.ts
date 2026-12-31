/** The driver writes this variable, and the add-on in the process of Pi reads it. */
export const OLD_COPIES_ENVIRONMENT_NAME = 'REGULAR_STAFF_OLD_COPIES';
export interface OldCopiesForPi {
  /** The module of this Pi that reads the MCP files. */
  readonly settings_reader: string;
  readonly names: readonly string[];
}
