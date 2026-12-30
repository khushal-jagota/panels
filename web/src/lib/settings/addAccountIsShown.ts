import type { DriverPresentation } from "../drivers/contracts";

/** The server names the agents that offer "Add account". A test shows it for each other agent that can
 *  keep several logins apart, with `localStorage["show-add-account"] = "yes"`. */
export function addAccountIsShown(driver: DriverPresentation | null): boolean {
  return driver?.several_accounts === true && (driver.offers_add_account === true || testSwitchIsOn());
}
function testSwitchIsOn(): boolean {
  try { return localStorage.getItem("show-add-account") === "yes"; } catch { return false; }
}
