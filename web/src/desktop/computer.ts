import { desktopWords } from "../../../desktop/src/this_computer/words";
import { desktopBridge } from "./bridge";

// Older apps only run on the Mac.
export const linuxDesktop = typeof window !== "undefined" && !!desktopBridge()?.linuxTailscale;
export const { computer, updateApp, notifications, tailscalePage, app } = desktopWords(linuxDesktop);
