import "./lib/savedEntries";
import { APP_ORIGINS, isAppProtocol } from "../../server/shared/appAddress";
import { mount } from "svelte";
import { keepSpinnersInStep } from "./lib/spinnerClock";
import { startAppearance } from "./lib/appearance.svelte";
import { followKeyPresses } from "./lib/keyPress";
import { followPhoneTextSize } from "./lib/phone/textSize";

keepSpinnersInStep(document);
startAppearance();
followPhoneTextSize();
// A short tap shows its whole press, on every entry (lib/keyPress.ts).
followKeyPresses(document);

if (isAppProtocol(location.protocol) && location.host === "capture") {
  void import("./desktop/CaptureWindow.svelte").then(({ default: Capture }) => {
    mount(Capture, { target: document.getElementById("app")! });
  });
} else if (isAppProtocol(location.protocol) && location.host === "setup") {
  void import("./desktop/DesktopSetup.svelte").then(({ default: Setup }) => {
    mount(Setup, { target: document.getElementById("app")! });
  });
} else if (isAppProtocol(location.protocol) && location.host === "update") {
  void import("./desktop/DesktopUpdate.svelte").then(({ default: Update }) => {
    mount(Update, { target: document.getElementById("app")! });
  });
} else if (window.parent !== window && location.search === "?desktop-preview") {
  window.addEventListener("message", event => {
    if (event.source !== parent || !APP_ORIGINS.includes(event.origin)) return;
    void import("./lib/desktopPreview").then(({ hostDesktopPreview }) => hostDesktopPreview(event));
  });
} else if (window.regularStaffMessagePicture) {
  const props = window.regularStaffMessagePicture;
  void import("./components/conversation/MessagePicture.svelte").then(({ default: MessagePicture }) => {
    mount(MessagePicture, { target: document.getElementById("app")!, props });
  });
} else if (window.regularStaffCardPicture) {
  const props = window.regularStaffCardPicture;
  // Only the command that draws a card sets this, before the page loads (server/tickets/card_cli/draw.ts).
  void import("./components/proposalCard/CardPicture.svelte").then(({ default: CardPicture }) => {
    mount(CardPicture, { target: document.getElementById("app")!, props });
  });
} else if (import.meta.env.MODE === "calendar-try") {
  void import("./components/calendar/try/start").then(() => import("./startApp"));
} else {
  void import("./startApp");
}
