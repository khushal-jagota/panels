export type DriverIconMediaType = "image/svg+xml" | "image/png";

export type DriverIconPresentation = {
  url: string;
  media_type: DriverIconMediaType;
  monochrome: boolean;
};

export type DriverPresentation = {
  driver_kind: string;
  label: string;
  machine_named?: boolean;
  icon: DriverIconPresentation;
  accent_color: string;
  checks_for_updates: boolean;
  signs_out?: boolean;
};

export type DriversResponse = {
  drivers: DriverPresentation[];
  default_backend_instance_id: string;
};
