export type DriverIconMediaType = 'image/svg+xml' | 'image/png';

export type DriverIconPresentation = {
  url: string;
  media_type: DriverIconMediaType;
  monochrome: boolean;
};

export type DriverPresentation = {
  driver_kind: string;
  label: string;
  machine_named?: boolean;
  account_name?: string;
  first_in_setup?: true;
  worker_only?: true;
  installed_by_person?: { how: string; page: string };
  icon: DriverIconPresentation;
  accent_color: string;
  checks_for_updates: boolean;
  signs_out?: boolean;
  /** Nothing proves that its sign-out ends the login at the provider. */
  provider_can_list_login?: true;
  /** A sentence to show before a sign-out. */
  sign_out_warning?: string;
  several_accounts?: boolean;
  switches_chat_account?: boolean;
  /** Compatibility with older apps and homes. */
  offers_add_account?: true;
};

export type DriversResponse = {
  drivers: DriverPresentation[];
  default_backend_instance_id: string;
};
/** The detail of a login that is only the key in the machine's environment. No sign-out ends it. */
export const MACHINE_KEY_LOGIN = 'API key';
