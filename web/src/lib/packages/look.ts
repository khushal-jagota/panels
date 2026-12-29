import type { Avatar } from "../../../../server/managers/logic/avatar";
import { AVATAR_CHARACTERS, AVATAR_COLOURS, AVATAR_EYES, current_colour } from "../../../../server/managers/logic/avatar";
import type { PackageSummary } from "../../../../server/packages/contracts";

export type PackageLook = { avatar: Avatar; colour: string };

const known = <Name extends string>(names: readonly Name[], name: string): Name => names.find((item) => item === name) ?? names[0]!;

/** A newer Regular Staff can publish a look that this one does not know. */
export const packageLook = ({ avatar, colour }: Pick<PackageSummary, "avatar" | "colour">): PackageLook => ({
  avatar: { character: known(AVATAR_CHARACTERS, avatar.character), eyes: known(AVATAR_EYES, avatar.eyes) },
  colour: current_colour(known(AVATAR_COLOURS, colour)),
});
