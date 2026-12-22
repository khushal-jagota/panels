/* The startup module loads after the page, so the load event can be over before this runs. */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator) || location.protocol === "panels:") return;
  const register = () => void navigator.serviceWorker.register("/service-worker.js", { scope: "/" });
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
