/** Mechanical type projection of T3 75e4ceb9. See T3-LICENSE and frontend-translation.md. */
import type { IsoDateTime, NonNegativeInt, ProviderDriverKind, ProviderInstanceId, TrimmedNonEmptyString, UsageLimitSourceId } from "./index";

export type ServerProviderUsageLimits = {
  readonly checkedAt: IsoDateTime;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly resetCredits?: ServerProviderResetCredits;
  readonly unavailable?: {
  readonly reason: "unsupported" | "probeFailed";
  readonly message?: TrimmedNonEmptyString;
};
};

export type ServerProviderUsageWindow = {
  readonly id: TrimmedNonEmptyString;
  readonly kind: "session" | "weekly" | "monthly" | "other";
  readonly label: TrimmedNonEmptyString;
  readonly usedPercent: number;
  readonly resetsAt?: IsoDateTime;
  readonly windowDurationMins?: NonNegativeInt;
};

export type ServerProviderResetCredits = {
  readonly availableCount: NonNegativeInt;
  readonly nextExpiresAt?: IsoDateTime;
  readonly nextCreditId?: TrimmedNonEmptyString;
};

export type ProviderUsageLimitsUpdate = {
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
};

export type UsageLimitSourceAccount = {
  readonly id: TrimmedNonEmptyString;
  readonly driver: ProviderDriverKind;
  readonly email?: TrimmedNonEmptyString;
  readonly plan?: TrimmedNonEmptyString;
  readonly usageLimits: ServerProviderUsageLimits;
};

export type UsageLimitSourceSnapshot = {
  readonly id: UsageLimitSourceId;
  readonly kind: "cliproxy";
  readonly label: TrimmedNonEmptyString;
  readonly checkedAt: IsoDateTime;
  readonly accounts: ReadonlyArray<UsageLimitSourceAccount>;
  readonly error?: TrimmedNonEmptyString;
};

export type UsageLimitSourceSnapshots = ReadonlyArray<UsageLimitSourceSnapshot>;

export type UsageLimitSourceConsumeResetCreditInput = {
  readonly sourceId: UsageLimitSourceId;
  readonly accountId: TrimmedNonEmptyString;
  readonly creditId: TrimmedNonEmptyString;
};

export type ProviderConsumeResetCreditInput = {
  readonly instanceId: ProviderInstanceId;
} | UsageLimitSourceConsumeResetCreditInput;

export type ProviderConsumeResetCreditOutcome = "reset" | "nothingToReset" | "noCredit" | "alreadyRedeemed";

export type ProviderConsumeResetCreditResult = {
  readonly outcome: ProviderConsumeResetCreditOutcome;
  readonly warning?: TrimmedNonEmptyString;
};

export type UsageLimitsReport = {
  readonly createdAt: IsoDateTime;
  readonly accounts: ReadonlyArray<{
  readonly id: TrimmedNonEmptyString;
  readonly driver: ProviderDriverKind;
  readonly label: TrimmedNonEmptyString;
  readonly plan?: TrimmedNonEmptyString;
  readonly email?: TrimmedNonEmptyString;
  readonly sourceLabel?: TrimmedNonEmptyString;
  readonly instanceId?: ProviderInstanceId;
  readonly resetCreditInput?: ProviderConsumeResetCreditInput;
  readonly displayName?: string;
  readonly accentColor?: string;
  readonly limits: ServerProviderUsageLimits;
}>;
  readonly notices: ReadonlyArray<string>;
};
