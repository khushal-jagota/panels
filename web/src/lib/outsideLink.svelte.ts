/** A link, pressed on the page of an agent that asks first. The address can carry
 *  something out, so the person sees all of it before it opens. */
let asked = $state.raw<{ address: string; open: () => void } | null>(null);

export const outsideLink = {
  get request() { return asked; },
  close(): void { asked = null; },
};
export function askOutside(address: string, open: () => void): void { asked = { address, open }; }

/** The most characters that the box shows. */
export const SHOWN_CHARACTERS = 600;
