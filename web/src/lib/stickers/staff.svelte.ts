import { createQuery } from "@tanstack/svelte-query";
import type { Look } from "../avatars/avatars.svelte";
import { navigationApplication } from "../navigation/application.svelte";
import { queries } from "../queryCatalogue";

export type StaffMember = { id: string; name: string; look: Look };

/** The Boss, then the Managers in sidebar order. Call it while a component starts. */
export function stickerStaff(): { readonly current: StaffMember[] } {
  const avatars = createQuery(() => queries.avatars());
  const navigation = navigationApplication();
  const current = $derived.by(() => {
    if (!avatars.data) return [];
    const view = navigation?.selectors.effective;
    const titles = new Map((view ? navigation!.presentationFor(view).managers : []).map((manager) => [manager.id, manager.title]));
    return [{ id: "chief", name: "The Boss", look: avatars.data.chief }, ...avatars.data.managers.filter((manager) => !manager.settled)
      .map((manager) => ({ id: manager.id, name: titles.get(manager.id) ?? "Manager", look: manager }))]
      .map(({ look: { avatar, colour, black_and_white }, ...person }: { id: string; name: string; look: Look }) => ({ ...person, look: { avatar, colour, black_and_white } }));
  });
  return { get current() { return current; } };
}
