export interface DriverIcon {
  readonly file: URL;
  readonly monochrome: boolean;
}
export interface DriverClientDefinition {
  readonly label: string;
  readonly machine_named?: boolean;
  /** Whose account signs this agent in, when its label does not say it. */
  readonly account_name?: string;
  /** Regular Staff cannot install this agent. `{machine}` stands for the machine that needs it. */
  readonly installed_by_person?: { readonly how: string; readonly page: string };
  readonly icon: DriverIcon;
  readonly accent_color: string;
}
