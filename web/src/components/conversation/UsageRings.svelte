<script lang="ts">
  import type { BackendUsageWindow } from "../../lib/conversation/wire";
  import { limitHasReset, RESET_LIMIT } from "../../lib/usage/usageAccounts";
  import { lowestLimit } from "../../lib/conversation/accountCards";
  import { usageIsNearlySpent, usageWindow } from "../../lib/conversation/usagePresentation";

  let {
    windows,
    label = "Usage allowances",
    compact = false,
    lowest = false,
    checking = false
  }: {
    windows: readonly BackendUsageWindow[];
    checking?: boolean;
    label?: string;
    compact?: boolean;
    /** Draw the limit with the least left, not the weekly one. */
    lowest?: boolean;
  } = $props();

  let shown = $derived(lowest ? lowestLimit(windows) : usageWindow(windows, "seven_day"));
  let values = $derived(
    [{ kind: shown?.kind ?? "seven_day", label: ringName(shown), window: shown, hasReset: shown !== null && limitHasReset(shown.resets_at, Date.now()) }]
      .filter((value) => !compact || value.window !== null)
  );

  function ringName(limit: BackendUsageWindow | null): string {
    return `${limit?.kind === "five_hour" ? "5 hours" : "week"}${limit?.model_id ? ` (${limit.model_id})` : ""}`;
  }

  function circumference(radius: number): number {
    return 2 * Math.PI * radius;
  }

  function dash(remainingPercent: number, radius: number): string {
    const total = circumference(radius);
    const remaining = total * remainingPercent / 100;
    return `${remaining} ${total - remaining}`;
  }

  function ringLabel(label: string, window: BackendUsageWindow | null, hasReset: boolean): string {
    if (checking) return `${label}: checking`;
    if (window === null) return `${label}: nothing reported`;
    if (hasReset) return `${label}: ${RESET_LIMIT.spoken}`;
    const warning = usageIsNearlySpent(window.used_percent) ? ", warning, nearly spent" : "";
    const left = `${label}: ${window.remaining_percent}% remaining${warning}`;
    if (window.resets_at === null) return left;
    const reset = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(new Date(window.resets_at));
    return `${left}, resets ${reset}`;
  }
</script>

{#if values.length > 0}
<span class="usage-rings" class:compact role="group" aria-label={label} aria-hidden={compact && lowest}>
  {#each values as value (value.label)}
    <span
      class="usage-ring"
      class:absent={value.window === null}
      class:spent={!checking && !value.hasReset && value.window !== null && usageIsNearlySpent(value.window.used_percent)}
      class:checking
      title={ringLabel(value.label, value.window, value.hasReset)}
      aria-label={ringLabel(value.label, value.window, value.hasReset)}
      data-usage-window={value.kind}
      data-usage-percent={value.hasReset ? undefined : value.window?.used_percent}
      data-remaining-percent={value.hasReset ? undefined : value.window?.remaining_percent}
    >
      <span class="usage-ring-visual">
        <svg
          width={compact ? 18 : 34}
          height={compact ? 18 : 34}
          viewBox={`0 0 ${compact ? 18 : 34} ${compact ? 18 : 34}`}
          aria-hidden="true"
        >
          <circle
            cx={compact ? 9 : 17}
            cy={compact ? 9 : 17}
            r={compact ? 7 : 14}
            fill="none"
            stroke="var(--usage-ring-track)"
            stroke-width={compact ? 2 : 2.5}
            stroke-dasharray={value.window === null ? "2 3" : undefined}
          />
          {#if value.window !== null && !checking && !value.hasReset}
            <circle
              class="usage-ring-arc"
              cx={compact ? 9 : 17}
              cy={compact ? 9 : 17}
              r={compact ? 7 : 14}
              fill="none"
              stroke={usageIsNearlySpent(value.window.used_percent) ? "var(--accent-error)" : "var(--text-faint)"}
              stroke-width={compact ? 2 : 2.5}
              stroke-dasharray={dash(value.window.remaining_percent, compact ? 7 : 14)}
              transform={`rotate(-90 ${compact ? 9 : 17} ${compact ? 9 : 17})`}
            />
          {/if}
        </svg>
        {#if !compact || (lowest && !checking && value.window?.remaining_percent === 0)}
          <span class="usage-ring-percent" aria-hidden="true">{value.hasReset ? RESET_LIMIT.percent : value.window === null || checking ? "—" : value.window.remaining_percent}</span>
        {/if}
      </span>
      {#if !compact}<span class="usage-ring-label" aria-hidden="true">{value.label}</span>{/if}
    </span>
  {/each}
</span>
{/if}

<style>
  .usage-rings { display: inline-flex; gap: var(--space-2); --usage-ring-track: color-mix(in srgb, var(--tone-secondary) 28%, transparent); }
  .usage-rings.compact { gap: var(--space-2); }
  .usage-ring { display: grid; justify-items: center; gap: var(--space-1); }
  .usage-ring-visual { display: grid; place-items: center; }
  .usage-ring-visual > * { grid-area: 1 / 1; }
  .usage-ring svg { display: block; }
  .usage-ring-percent {
    color: var(--text-faint);
    font-family: var(--font-mono);
    font-size: var(--type-xs);
    line-height: 1;
  }
  .usage-ring-label { color: var(--text-faintest); font-family: var(--font-mono); font-size: var(--type-xs); line-height: 1; }
  .usage-ring.absent .usage-ring-percent { color: var(--text-faintest); }
  .usage-ring.spent .usage-ring-percent { color: var(--accent-error); }
  .usage-ring-arc { animation: usage-ring-appear var(--timing-move-duration) var(--timing-ease); }
  @keyframes usage-ring-appear { from { opacity: 0; } }
  .usage-ring.checking circle { animation: usage-ring-pulse 1.2s ease-in-out infinite; }
  @keyframes usage-ring-pulse { 50% { opacity: .45; } }
  @media (prefers-reduced-motion: reduce) { .usage-ring-arc, .usage-ring.checking circle { animation: none; } }
  :global([data-conversation-composer]) .usage-rings { --usage-ring-track: rgb(var(--lift-rgb) / 14%); }
  :global([data-conversation-composer]) .usage-ring-percent,
  :global([data-conversation-composer]) .usage-ring-label {
    font-family: var(--cv-font);
    font-variant-numeric: tabular-nums;
    color: var(--cv-t3);
  }
  :global([data-conversation-composer]) .usage-ring.spent .usage-ring-percent { color: var(--cv-danger); }
</style>
