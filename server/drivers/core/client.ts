export interface DriverIcon {
  readonly file: URL;
  readonly monochrome: boolean;
}
export interface DriverClientDefinition {
  readonly label: string;
  readonly machine_named?: boolean;
  readonly icon: DriverIcon;
  readonly accent_color: string;
}
