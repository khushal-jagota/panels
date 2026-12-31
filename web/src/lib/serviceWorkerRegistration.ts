import { isAppProtocol } from "../../../server/shared/appAddress";
import { installedOnPhone } from "./phone/isInstalled";

/* The startup module loads after the page, so the load event can be over before this runs. */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator) || isAppProtocol(location.protocol)) return;
  // Only the app on a phone starts with no connection. In every other browser the worker answers no page.
  const script = installedOnPhone() ? "/service-worker.js?saved-start" : "/service-worker.js";
  const register = () => void navigator.serviceWorker.register(script, { scope: "/" });
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
