import { describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";
import UsageRings from "../src/components/conversation/UsageRings.svelte";
import { removalLines, type AccountUse } from "../src/lib/agentAccounts";
import { sendBodyFor } from "../src/lib/conversation/composer";
import { pickerRowText } from "../src/lib/conversation/modelPicker";
import { accountCards, leftText } from "../src/lib/conversation/accountCards";
import { applyComposerRunSelectionIntent, resolveComposerRunControls } from "../src/lib/conversation/runControls/logic/runSelection";
import type { ComposerRunControlsInput } from "../src/lib/conversation/runControls/contracts";
import type { BackendAccount, BackendSnapshot, BackendUsageWindow } from "../src/lib/conversation/wire";
import { addAccountIsShown } from "../src/lib/settings/addAccountIsShown";
import { readiness } from "./support/backendReadiness";
import { DRIVERS } from "./support/drivers";

const limit = (kind: BackendUsageWindow["kind"], remaining: number, resets_at: string | null = "2999-01-01T00:00:00Z"): BackendUsageWindow =>
  ({ kind, used_percent: 100 - remaining, remaining_percent: remaining, resets_at, model_id: null, model_ids: [] });
const models = ["large", "small"].map(model_id => ({ model_id, display_name: null, enabled: true,
  option_descriptors: [{ type: "select" as const, id: "reasoning_effort", label: "Reasoning", role: "reasoning" as const,
    options: ["medium", "high"].map(id => ({ id, label: id })) }] }));
const card: BackendSnapshot = {
  backend_key: "claude", installed: true, readiness: readiness(), executable_path: null, version: null, identity: null,
  available_models: models, reasoning_effort_options: ["medium", "high"], default_model_id: "large", cached_usage: null, update_advisory: null, diagnoses: []
};
function account(account_id: string, name: string, more: Partial<BackendAccount> = {}): BackendAccount {
  const { identity, available_models, reasoning_effort_options, default_model_id, cached_usage } = card;
  return { account_id, name, is_default: false, readiness: readiness(), identity, available_models, reasoning_effort_options,
    default_model_id, cached_usage, ...more } as BackendAccount;
}
const usage = (...windows: BackendUsageWindow[]) => ({ cached_usage: { windows } as BackendSnapshot["cached_usage"] });
const signedOut = { ...readiness(), selectable: false, reason: "Sign in to Claude first.", login: { ...readiness().login, state: "signed_out" as const } };
const several: BackendSnapshot = { ...card, accounts: [
  account("claude", "Personal", usage(limit("five_hour", 90), limit("seven_day", 81))),
  account("acc_work", "Work", { is_default: true, ...usage(limit("five_hour", 12), limit("seven_day", 60)) }),
  account("acc_studio", "Studio", { readiness: signedOut })
] };
const input = (more: Partial<ComposerRunControlsInput> = {}): ComposerRunControlsInput => ({
  selection: null, backendKey: "claude", accountId: null, conversationExists: false, running: false,
  current: { backendKey: null, model: null, reasoningEffort: null }, models, backends: [several], drivers: [],
  effortOptions: ["medium", "high"], startsOnModel: "small", startsOnReasoningEffort: "high", inputDisabled: false,
  hasSendableContent: true, sendsInFlight: 0, ...more
});

describe("one row for each account", () => {
  // A ring replaces only the percentage. A refusal must stay visible and the number must remain accessible.
  it("keeps the lowest active limit in the row description when the ring replaces the text", () => {
    const accounts = several.accounts!.map((row, i) => ({
      ...row, name: i === 1 ? "new@example.org" : row.name,
      identity: { status: "authenticated" as const, account_label: i ? "NEW@example.org" : "og@example.org", detail: null }
    }));
    const { picker } = resolveComposerRunControls(input({ backends: [{ ...several, accounts }] }));
    expect(picker.backends.map(row => row.email)).toEqual(["og@example.org", undefined, undefined]);
    expect(picker.backends.map(row => [row.name, row.detail, row.program])).toEqual([
      ["Claude Personal", "81% left", "claude"], ["Claude new@example.org", "12% left", "claude"], ["Claude Studio", "Not signed in", "claude"]]);
    const [personal, work, studio] = picker.backends;
    expect(pickerRowText(personal!, "81% left")).toEqual({ detail: undefined, description: "81% left" });
    expect(pickerRowText(work!, null).detail).toBe("12% left");
    expect(pickerRowText(studio!, null).detail).toBe("Not signed in");
    expect(pickerRowText({ ...work!, detail: "Resets tomorrow" }, "12% left").detail).toBe("Resets tomorrow");
    expect([picker.backendKey, picker.account, picker.backends[2]!.reason]).toEqual(["acc_work", "new@example.org", "Sign in to Claude first."]);
    const ring = (windows: BackendUsageWindow[]) => /data-remaining-percent="(\d+)"/.exec(render(UsageRings, { props: { windows, compact: true, lowest: true } }).body)?.[1];
    const left = accountCards([several]).map(row => row.cached_usage?.windows ?? []);
    expect(left.slice(0, 2).map(ring)).toEqual(["81", "12"]);
    expect(ring([limit("five_hour", 3, "2000-01-01T00:00:00Z"), limit("seven_day", 40)])).toBe("40");
    const empty = render(UsageRings, { props: { windows: [limit("five_hour", 0)], compact: true, lowest: true } }).body;
    expect(empty).toContain(">0</span>");
    // A new account has a limit without a reset time.
    const unused = [limit("five_hour", 100, null)];
    expect([ring(unused), leftText(usage(...unused))]).toEqual(["100", "100% left"]);
    expect(render(UsageRings, { props: { windows: unused, compact: true, lowest: true } }).body).not.toContain("resets");
  });

  // Risk: a person with one account sees a name, or a send names an account that nobody chose.
  it("changes nothing for a program with one account", () => {
    const { picker } = resolveComposerRunControls(input({ backends: [card] }));
    expect(picker.backends).toMatchObject([{ key: "claude", account: null }]);
    expect(picker.backends[0]).not.toHaveProperty("detail");
    expect(picker.account).toBeNull();
    const selection = applyComposerRunSelectionIntent(input({ backends: [card] }), { intent: "choose_model", model: "large", reasoningEffort: "high" });
    expect(resolveComposerRunControls(input({ backends: [card], selection })).carriedRunSelection).toEqual({ backendKey: "claude", model: "large", reasoningEffort: "high" });

    // The server names the agents that offer a second account. An older server names none.
    const shown = (more: object) => addAccountIsShown({ ...DRIVERS[1]!, ...more });
    const each = () => [shown({ several_accounts: true, offers_add_account: true }), shown({ several_accounts: true }), shown({})];
    expect(each()).toEqual([true, false, false]);
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "show-add-account" ? "yes" : null });
    try { expect(each()).toEqual([true, true, false]); } finally { vi.unstubAllGlobals(); }
  });

  it("sends the chosen account with the same model and reasoning in new and running chats", () => {
    const current = { backendKey: "claude", accountId: "acc_work", model: "small", reasoningEffort: "medium" };
    const available = { ...several, accounts: [
      account("claude", "Personal", { readiness: readiness("signed_in") }), ...several.accounts!.slice(1),
      account("acc_other", "Other")
    ] };
    const chat = input({ accountId: current.accountId, conversationExists: true, running: true, deliveryMode: "send_now", current,
      drivers: [{ ...DRIVERS[1]!, offers_add_account: true }], backends: [available, { ...card, backend_key: "codex" }] });
    const choose = (row: string, from = chat) => applyComposerRunSelectionIntent(from, { intent: "choose_backend", row });
    const selected = choose("codex");
    expect(selected).toMatchObject({backendKey:"codex",accountId:"codex"});
    const other = resolveComposerRunControls({...chat,selection:selected});
    expect(other.deliveryMode).toBe("queue");
    expect(other.carriedRunSelection).toMatchObject({backendKey:"codex",accountId:"codex",model:"large"});
    expect(choose("acc_studio")).toBeNull();
    expect(choose("acc_other")).toBeNull();
    expect(choose("claude", { ...chat, drivers: [] })).toBeNull();
    expect(choose("claude", { ...chat, drivers: [{ ...DRIVERS[1]!, offers_add_account: true, switches_chat_account: false }] })).toBeNull();
    expect(choose("claude", { ...chat, drivers: [{ ...DRIVERS[1]!, switches_chat_account: true }] })).toMatchObject({ accountId: "claude" });

    const fresh = { ...current, accountId: null, reasoningEffort: "high" };
    for (const [from, runsNow, conversationId] of [[input(), fresh, null], [chat, current, "existing"]] as const) {
      const selection = choose("claude", from);
      const view = resolveComposerRunControls({ ...from, selection });
      expect(view.picker.account).toBe("Personal");
      const body = sendBodyFor({
        message: { content: [], senderLabel: "owner", mode: view.deliveryMode, messageId: "m", sentAtUnixMilliseconds: 1 },
        runsNow, selection: view.carriedRunSelection, conversationId
      });
      expect(body).toMatchObject({ backend_key: "claude", account_id: "claude", model: "small", reasoning_effort: runsNow.reasoningEffort });
      if (conversationId) {
        expect(view.picker.backends.find(row => row.key === "acc_other")?.reason).toContain("Sign-in");
        expect(view.showDeliveryMode).toBe(false);
        expect(body).toMatchObject({ conversation_id: conversationId, mode: "queue" });
        expect(resolveComposerRunControls({ ...from, selection, running: false }).deliveryMode).toBe("steer");
      }
    }

    // On another machine the chosen agent, clicked again, is no choice, and a changed model names no account.
    const own = input({ accountId: "acc_work" });
    expect(applyComposerRunSelectionIntent(own, { intent: "choose_backend", row: "acc_work" })).toBeNull();
    const changed = applyComposerRunSelectionIntent(own, { intent: "choose_model", model: "large", reasoningEffort: "high" });
    expect(resolveComposerRunControls({ ...own, selection: changed }).carriedRunSelection).toEqual({ backendKey: "claude", model: "large", reasoningEffort: "high" });

    // A cloud computer runs only the first account, and its menu names none. Without the account the same model looks unchanged.
    const cloud = input({ backends: [card], accountId: "acc_work", runsOnFirstAccount: true });
    for (const intent of [{ intent: "choose_backend", row: "claude" }, { intent: "choose_model", model: "small", reasoningEffort: "high" }] as const) {
      const picked = resolveComposerRunControls({ ...cloud, selection: applyComposerRunSelectionIntent(cloud, intent) }).carriedRunSelection;
      expect(picked).toEqual({ backendKey: "claude", accountId: "claude", model: "small", reasoningEffort: "high" });
    }
  });

  it("keeps the name of a removed account, also when one account is left", () => {
    const removed = input({ backends: [card], conversationExists: true, accountId: "acc_work",
      current: { backendKey: "claude", accountId: "acc_work", model: "large", reasoningEffort: "medium" },
      removedAccounts: [{ account_id: "acc_work", program: "claude", name: "Work" }] });
    expect(resolveComposerRunControls(removed).picker).toMatchObject({ account: "Work", backendKey: "acc_work", modelValue: "large" });
    const recovery = { ...removed, drivers: [{ ...DRIVERS[1]!, offers_add_account: true as const }],
      backends: [{ ...card, readiness: readiness("signed_in") }] };
    const selection = applyComposerRunSelectionIntent(recovery, { intent: "choose_backend", row: "claude" });
    expect(resolveComposerRunControls({ ...recovery, selection })).toMatchObject({ picker: { account: null }, carriedRunSelection: { accountId: "claude" } });
  });
});

it("says only what a removal really does", () => {
  const nothing: AccountUse = { running_agents: [], managers: [], open_ticket_count: 0, reviewing_agent_count: 0, new_default_choices: [], can_sign_out: true };
  const said = (use: Partial<AccountUse>) => removalLines({ ...nothing, ...use }).map(line => [line.strong, line.text].filter(Boolean).join(" "));
  expect(said({ running_agents: [{ title: "Fix the invoice export" }, { title: "Research" }], managers: [{ title: "Research" }], open_ticket_count: 3,
    reviewing_agent_count: 1, new_default_choices: [{ account_id: "claude", name: "Personal" }] })).toEqual([
    "Its 2 running agents stop at once: Fix the invoice export and Research.",
    "Research, 3 tasks and 1 reviewing agent use this account and cannot start until you choose another.",
    "Old conversations stay readable. Their text stays on the machine.",
    "Its login and settings are deleted.",
    "Personal becomes the default."]);
  expect(said({ managers: [{ title: "Research" }], open_ticket_count: 3, schedule_count: 1, reviewing_agent_count: 1 })[0]).toBe(
    "Research, 3 tasks, 1 schedule and 1 reviewing agent use this account and cannot start until you choose another.");
  expect(said({ can_sign_out: false })).toEqual(["Old conversations stay readable. Their text stays on the machine.",
    "Its login and settings are deleted. The provider can still list the login."]);
  expect(said({ sign_out_warning: "This can also sign you out of Codex on your other computers." }).at(-1))
    .toBe("Its login and settings are deleted. This can also sign you out of Codex on your other computers.");
});
