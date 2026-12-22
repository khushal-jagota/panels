export interface LaunchConfiguration<
  Backend extends string = string,
  Model extends string | null = string,
> {
  employee_backend: Backend;
  employee_launch_model: Model;
  employee_launch_reasoning_effort: string | null;
}
