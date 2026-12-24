import type { UsageAccountWindow } from "./usageAccounts";

export type UsageWindowRow = { readonly window: UsageAccountWindow; readonly label: string };
export type UsageWindowGroup = { readonly model_scope: string | null; readonly rows: readonly UsageWindowRow[] };

export function usageWindowGroups(windows: readonly UsageAccountWindow[]): UsageWindowGroup[] {
  const groups = new Map<string | null, UsageWindowRow[]>([[null, []]]);
  for (const window of windows) {
    const rows = groups.get(window.model_scope) ?? [];
    groups.set(window.model_scope, rows);
    rows.push({ window, label: usageWindowRowLabel(window) });
  }
  return [...groups].filter(([, rows]) => rows.length).map(([model_scope, rows]) => ({ model_scope, rows }));
}

export function usageWindowRowLabel(window: Pick<UsageAccountWindow, "label" | "model_scope">): string {
  const ending = window.model_scope === null ? null : ` · ${window.model_scope}`;
  return ending !== null && window.label.endsWith(ending) && window.label.length > ending.length
    ? window.label.slice(0, -ending.length)
    : window.label;
}

/** The whole name of a window, for places with no scope heading. The server joins the two parts
 *  with a dot that the iPhone app reads, so this does not show that text as it is. */
export function usageWindowName(window: Pick<UsageAccountWindow, "label" | "model_scope">): string {
  const row = usageWindowRowLabel(window);
  return row === window.label ? row : `${row} (${window.model_scope})`;
}
