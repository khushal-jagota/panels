/** The app opened from the Home Screen. */
export const installed = () => typeof window !== "undefined" && !!window.matchMedia
  && (window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);

/** The same on a phone, also when the phone lies on its side. */
export const installedOnPhone = () => installed() && Math.min(screen.width, screen.height) < 720;
