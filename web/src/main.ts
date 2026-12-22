import { mount } from "svelte";
import { keepSpinnersInStep } from "./lib/spinnerClock";
import { startAppearance } from "./lib/appearance.svelte";
import { followKeyPresses } from "./lib/keyPress";

keepSpinnersInStep(document);
startAppearance();
// A short tap shows its whole press, on every entry (lib/keyPress.ts).
followKeyPresses(document);

if (location.protocol === "panels:" && location.host === "setup") {
  void import("./desktop/DesktopSetup.svelte").then(({ default: Setup }) => {
    mount(Setup, { target: document.getElementById("app")! });
  });
} else if (location.protocol === "panels:" && location.host === "update") {
  void import("./desktop/DesktopUpdate.svelte").then(({ default: Update }) => {
    mount(Update, { target: document.getElementById("app")! });
  });
} else if (window.parent !== window && location.search === "?desktop-preview") {
  window.addEventListener("message", event => {
    if (event.source !== parent || event.origin !== "panels://app") return;
    void import("./lib/desktopPreview").then(({ hostDesktopPreview }) => hostDesktopPreview(event));
  });
} else {
  void import("./startApp");
}
