/** Mechanical type projection of T3 75e4ceb9. See T3-LICENSE and frontend-translation.md. */

export type NonNegativeInt = number;

export type TrimmedNonEmptyString = string;

export type IsoDateTime = string;

export type EnvironmentId = string & { readonly __brand: "EnvironmentId" };

export const EnvironmentId = {
  make(value: string): EnvironmentId {
    if (typeof value !== "string" || value.length === 0) throw new TypeError("Expected a non-empty string");
    return value as EnvironmentId;
  },
};
