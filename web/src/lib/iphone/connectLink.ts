/** The link that the iPhone scans to join this home.
 *
 * The home's address follows `#`, so a browser never sends it to regularstaff.com. With the
 * iPhone app installed, the Camera opens the link in the app, which reads the address from the
 * fragment. Without it, the page at /connect sends the person to the app.
 */
export const IPHONE_CONNECT_PAGE = "https://regularstaff.com/connect";

/** The link for an HTTPS home origin, such as https://mira-server.tail3f9c2.ts.net. */
export function iphoneConnectLink(homeOrigin: string): string {
  return `${IPHONE_CONNECT_PAGE}#${new URL(homeOrigin).host}`;
}
