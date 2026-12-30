import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";

import UsageRings from "../src/components/conversation/UsageRings.svelte";
import UsageLedger from "../src/components/usage/UsageLedger.svelte";
import UsageCardWithQueryClient from "./fixtures/UsageCardWithQueryClient.svelte";
import type { UsageAccount, UsageAccounts, UsageAccountWindow } from "../src/lib/usage/usageAccounts";

const NOW = Date.parse("2026-12-11T12:00:00Z");

function window(id: string, remaining: number, resets_at: string | null): UsageAccountWindow {
  return { id, kind: "five_hour", label: "5 hours", used_percent: 100 - remaining, remaining_percent: remaining, resets_at, model_scope: null };
}

const current: UsageAccount = {
  account_key: "a", backend_key: "codex", account_label: null, plan: null, observed_at: "2026-12-11T11:59:00Z",
  windows: [window("w", 100, null)], checking: false, failure: null
};

function draw(...accounts: UsageAccount[]): string {
  const reading: UsageAccounts = {
    refresh: { running: false, accounts_checking: 0, accounts_in_run: 0 },
    observed_at: current.observed_at,
    accounts
  };
  return render(UsageCardWithQueryClient, { props: { reading } }).body;
}

describe("Usage card limit rows", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it("marks the saved bar with its age after a failed refresh and keeps the reset and spoken percent", () => {
    const body = draw(current, {
      ...current, account_key: "b", backend_key: "claude", observed_at: "2026-12-11T09:00:00Z",
      windows: [window("w", 60, "2026-12-11T12:44:00Z")],
      failure: { outcome: "failed", reason: "the provider did not answer", detail: "timeout", failed_at: "2026-12-11T12:00:00Z" }
    });
    const [fresh, saved] = body.split("</section>");
    expect(fresh).not.toContain("Couldn’t refresh");
    expect(saved).toContain("Couldn’t refresh, figures from 3 h ago");
    expect(body).toMatch(/data-usage-card-reset[^>]*>44m<\/b>/);
    expect(body).toContain('aria-valuetext="60% left, resets in 44m"');
    expect(body).not.toContain("% left</b>");
  });

  // A shared login belongs below all its names, once in each view.
  it("keeps the login with the names in both the ledger and the card", () => {
    const shared = { ...current, account_names: ["OG", "Work"], account_label: "og@example.org" };
    const same = { ...current, account_key: "b", account_names: ["new@example.org"], account_label: "new@example.org" };
    const accounts = [shared, same];
    for (const html of [draw(...accounts), render(UsageLedger, { props: { drivers: undefined, now: NOW, accounts } }).body]) {
      const text = html.replace(/<[^>]*>/g, " ");
      expect(text).toMatch(/OG and Work\s+og@example[.]org/);
      expect(text.match(/new@example[.]org/g)).toHaveLength(1);
      expect(html).toContain('title="og@example.org"');
    }
  });

  // Risk: a limit past its reset time shows its old percent, in red, as if it were current.
  it("shows no old figure after the reset time, and a faint dash when the reading has no reset", () => {
    const past = { ...window("w", 4, "2026-12-11T12:00:00Z") };
    const card = draw({ ...current, windows: [past] });
    expect(card).toMatch(/data-usage-card-reset[^>]*>reset<\/b>/);
    expect(card).toContain('aria-valuetext="This limit has reset. No new reading yet."');
    expect(card).toContain("width: 0%");
    const ledger = render(UsageLedger, { props: { drivers: undefined, now: NOW, accounts: [{ ...current, windows: [past] }] } }).body;
    const ring = render(UsageRings, { props: { windows: [{ ...past, kind: "seven_day", resets_at: "2026-12-11T12:00:00Z", model_id: null, model_ids: [] }] } }).body;
    expect(ledger.replace(/<[^>]*>/g, " ")).toMatch(/5 hours\s+—\s+reset\s/);
    expect(ring).toContain("week: This limit has reset. No new reading yet.");
    expect(ring).not.toContain("usage-ring-arc");
    for (const drawn of [card, ledger, ring]) expect(drawn).not.toMatch(/is-spent|4%|class="[^"]*\bspent\b/);

    const body = draw(current);
    expect(body).toMatch(/<b[^>]*data-usage-card-reset[^>]*class="[^"]*is-none[^"]*">—<\/b>/);
    expect(body).toContain('aria-valuetext="100% left"');
  });
});
