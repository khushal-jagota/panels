import type { ServerSetupView } from "../../../desktop/src/bridge";
import type { ServerSetupResultName } from "../../../desktop/src/server_setup_results";

/**
 * What a button does. `again`: the same address and password. `form`: back to the address.
 * `terminal`: the line for the server. `accept`: again, with the server's new key.
 */
export type NextStep = "again" | "form" | "terminal" | "accept" | "connect";
export interface ResultPage {
  title: string;
  main: { label: string; next: NextStep };
  second?: { label: string; next: NextStep };
}

/** These say what to correct, so they show on the form. */
export const ON_FORM: readonly ServerSetupResultName[] = ["unreachable", "wrong-password", "password-expired"];

const again = { label: "Try again", next: "again" } as const;
const another = { label: "Use another server", next: "form" } as const;
const onlyAnother = { title: "Setup stopped.", main: another };
const byTerminal = { title: "Setup stopped.", main: { label: "Use the terminal", next: "terminal" }, second: another } as const;

/** The results with a page of their own. All others stopped the setup, and a new try goes on. */
const PAGES: Partial<Record<ServerSetupResultName, ResultPage>> = {
  "not-visible-yet": { title: "Almost ready.", main: again, second: another },
  // Enter must not accept a changed key, so the safe way is the main button.
  "changed-key": { title: "Is this your server?", main: another, second: { label: "I reinstalled it", next: "accept" } },
  "key-refused": byTerminal,
  "no-password-sign-in": byTerminal,
  "not-an-administrator": byTerminal,
  unsupported: onlyAnother,
  "too-small": onlyAnother,
  "port-in-use": onlyAnother,
  "serve-in-use": onlyAnother,
  canceled: { title: "Setup is canceled.", main: again, second: another },
};

export function resultPage(result: NonNullable<ServerSetupView["result"]>, terminal: boolean, withKey: boolean): ResultPage {
  if (result.name === "home-exists")
    return { title: "It is already there.", main: result.origin ? { label: "Connect to it", next: "connect" } : again, second: another };
  // The form has no account to choose. With a key, the password can still make the changes.
  if (result.name === "not-an-administrator" && withKey)
    return { title: "Setup stopped.", main: { label: "Use a password", next: "form" }, second: another };
  const page = PAGES[result.name] ?? { title: "Setup stopped.", main: again, second: another };
  return page.main.next === "terminal" && !terminal ? onlyAnother : page;
}
