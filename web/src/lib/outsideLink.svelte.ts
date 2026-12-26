/** A link to another site, pressed on the page of an agent that asks first. The address can carry
 *  something out, so the person sees all of it before it opens. */
let asked = $state<string | null>(null);

export const outsideLink = {
  get address(): string | null { return asked; },
  close(): void { asked = null; },
};
export function askOutside(address: string): void { asked = address; }

/** The most characters that the box shows. */
export const SHOWN_CHARACTERS = 600;
