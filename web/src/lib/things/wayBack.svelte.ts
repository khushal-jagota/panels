import { CHIEF_LABEL } from "../../../../server/shared/identity";
import type { StaffOwner } from "../avatars/avatars.svelte";
import { createQuery } from "../createQuery";
import { navigationApplication } from "../navigation/application.svelte";
import { stepAt } from "../pageMove/steps";
import { settingsSectionLabel, type SettingsSection } from "../settings/address";
import { parseShellDestination } from "../shellDestination";
import type { Thing, ThingAddress } from "./contracts";
import { screenOf, thingParts } from "./parts";

/** The page one step back in this window, by the name that it has now. */
export function wayBack(address: () => ThingAddress) {
  // The step is read again when the address changes.
  const hash = $derived((void address(), stepAt(-1)?.hash ?? null));
  const destination = $derived(hash === null ? null : parseShellDestination(hash));
  const selection = $derived(destination?.workspace?.selection);
  const thing = $derived.by<Thing | null>(() => {
    if (selection?.kind === "ticket") return { kind: "ticket", id: selection.id };
    return destination?.name === "thing" && screenOf(destination.thing.kind) ? destination.thing : null;
  });
  const described = createQuery(() => ({ ...thingParts().describe(thing ?? { kind: "ticket", id: "" }), enabled: thing !== null }));
  const navigation = navigationApplication();
  const workspace = $derived(navigation?.selectors.effective ? navigation.presentationFor(navigation.selectors.effective) : null);

  const name = $derived.by<string | null>(() => {
    if (thing) return described.data && described.data.is !== "gone" ? described.data.name : null;
    if (selection?.kind === "chief") return CHIEF_LABEL;
    if (selection?.kind === "manager")
      return [...workspace?.managers ?? [], ...workspace?.settledManagers ?? []].find(({ id }) => id === selection.id)?.title ?? null;
    if (destination?.name === "review") return "Review";
    if (destination?.name === "what-has-changed") return "What has changed";
    if (destination?.name === "settings") return settingsSectionLabel(destination.params.section as SettingsSection);
    return null;
  });
  const owner = $derived<StaffOwner | null>(selection?.kind === "chief" ? { kind: "chief" } : selection?.kind === "manager" ? { kind: "manager", id: selection.id } : null);
  return {
    /** False in a new tab, and after a link from outside. */
    get leads() { return hash !== null; },
    get name() { return name; },
    get owner() { return owner; },
  };
}
