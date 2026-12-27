export interface LaunchConfiguration<
  Backend extends string = string,
  Model extends string | null = string,
> {
  employee_backend: Backend;
  employee_launch_model: Model;
  employee_launch_reasoning_effort: string | null;
}
/** What a Ticket, a Manager and The Boss save. A Worker type has no account: it can go to others. */
export interface AccountLaunchConfiguration<
  Backend extends string = string,
  Model extends string | null = string,
> extends LaunchConfiguration<Backend, Model> {
  /** Null: nobody named an account, so the default runs. */
  employee_account_id: string | null;
}
