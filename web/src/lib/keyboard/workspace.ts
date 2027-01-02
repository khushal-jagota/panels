import { cycleRailFocus } from "../railFocus.svelte";
import { returnPlace, reviewReturnPlace } from "../pageMove/returnPlace";
import { settingsHref } from "../settings/address";
import { installKeyboardLayer, keyboardOverlay, registerShortcut } from "./layer.svelte";
import { isTextBox } from "./shortcuts";
import { CALENDAR_HREF } from "../../components/calendar/address";
import { pageBox, pressDecision } from "./pageBox";
import { scrollPage } from "./scrollPage";
import { enterSidebar } from "./sidebar";
import { toggleStageSidebar, wideLayout } from "../stage/frame.svelte";
import { visit } from "../pageMove/visit";
import type { ShellDestination } from "../shellDestination";

// The keys that work on every page. Pages register their own (lib/keyboard/layer.svelte.ts).
export function installWorkspaceKeys(route: () => ShellDestination, officeOpen: () => boolean): () => void {
  function toggleOverlay(name: "commands" | "sheet"): void {
    if (officeOpen()) return;
    keyboardOverlay.open = keyboardOverlay.open === name ? null : name;
  }

  const stops = [
    installKeyboardLayer(),
    registerShortcut({ id: "commands", run: () => toggleOverlay("commands") }),
    registerShortcut({ id: "sheet", run: () => toggleOverlay("sheet") }),
    // Review, and pressed on Review, back to where the owner was.
    registerShortcut({ id: "review", run: () => { visit(route().name === "review" ? reviewReturnPlace() : "#/review"); } }),
    registerShortcut({ id: "calendar", run: () => { if (route().name !== "calendar") visit(CALENDAR_HREF); } }),
    registerShortcut({ id: "usage", run: () => { visit(settingsHref("usage")); } }),
    registerShortcut({ id: "settings", run: () => { visit(route().name === "settings" ? returnPlace() : settingsHref(null)); } }),
    registerShortcut({ id: "sidebar", available: () => wideLayout.current, run: toggleStageSidebar }),
    registerShortcut({ id: "focus", run: cycleRailFocus }),
    registerShortcut({ id: "box", available: () => route().name !== "review" && pageBox() !== null, run: () => pageBox()?.focus({ preventScroll: true }) }),
    registerShortcut({ id: "previous", available: () => wideLayout.current && route().name !== "review", run: () => { enterSidebar(); } }),
    ...(["approve", "sendBack"] as const).map((id) => {
      // Review has its own. On a task page the keys work on the proposal that waits there.
      const target = (from: Element | null): HTMLButtonElement | null => {
        if (route().name === "review" || document.querySelector('[data-accept][aria-expanded="true"]')) return null;
        const button = document.querySelector<HTMLButtonElement>(`[data-page-frame] [data-decision-row] ${id === "approve" ? "[data-accept]" : "[data-send-back]"}:not(:disabled)`);
        if (!button?.getClientRects().length || button.closest("[inert]")) return null;
        return isTextBox(from) && !button.closest("[data-proposal-id]")?.contains(from) ? null : button;
      };
      return registerShortcut({ id, target, available: (from) => target(from) !== null, run: (from) => { const button = target(from); if (button) pressDecision(button); } });
    }),
    registerShortcut({ id: "down", run: () => { scrollPage("ArrowDown"); } }),
    registerShortcut({ id: "up", run: () => { scrollPage("ArrowUp"); } }),
  ];
  return () => { for (const stop of stops) stop(); };
}
