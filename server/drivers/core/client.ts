export interface DriverIcon {
  readonly file: URL;
  readonly monochrome: boolean;
}
export interface DriverClientDefinition {
  readonly label: string;
  readonly machine_named?: boolean;
  /** Whose account signs this agent in. */
  readonly account_name?: string;
  /** The setup of a new home shows this agent first. The others stand behind one line. */
  readonly first_in_setup?: true;
  readonly worker_only?: true;
  readonly switches_chat_account?: true;
  /** Older apps use this for both adding accounts and switching in a chat. */
  readonly offers_add_account?: true;
  /** Regular Staff cannot install this agent. `{machine}` stands for the machine that needs it. */
  readonly installed_by_person?: { readonly how: string; readonly page: string };
  readonly icon: DriverIcon;
  readonly accent_color: string;
}
