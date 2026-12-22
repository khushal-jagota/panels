/** Mechanical type projection of T3 75e4ceb9, with `role` from b79d277c. See T3-LICENSE and frontend-translation.md. */
import type { TrimmedNonEmptyString } from "./baseSchemas.ts";

export type ModelCapabilities = {
  readonly optionDescriptors?: ReadonlyArray<ProviderOptionDescriptor>;
};

export type ProviderOptionDescriptor = SelectProviderOptionDescriptor | BooleanProviderOptionDescriptor;

export type SelectProviderOptionDescriptor = {
  readonly id: TrimmedNonEmptyString;
  readonly label: TrimmedNonEmptyString;
  readonly description?: TrimmedNonEmptyString;
  readonly type: "select";
  readonly role?: "reasoning";
  readonly options: ReadonlyArray<ProviderOptionChoice>;
  readonly currentValue?: TrimmedNonEmptyString;
  readonly promptInjectedValues?: ReadonlyArray<TrimmedNonEmptyString>;
};

export type ProviderOptionChoice = {
  readonly id: TrimmedNonEmptyString;
  readonly label: TrimmedNonEmptyString;
  readonly description?: TrimmedNonEmptyString;
  readonly isDefault?: boolean;
};

export type BooleanProviderOptionDescriptor = {
  readonly id: TrimmedNonEmptyString;
  readonly label: TrimmedNonEmptyString;
  readonly description?: TrimmedNonEmptyString;
  readonly type: "boolean";
  readonly currentValue?: boolean;
};
