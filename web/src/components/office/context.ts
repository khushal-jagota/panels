import { getContext, setContext } from "svelte";

export type OfficeContext = {
  /** A step stands in the office. The first one stands there at once, and only later ones move in. */
  opened: boolean;
  back: (() => void) | undefined;
  /** The step that owns `back`. The step before it still ends its motion, and must not clear it. */
  backOf: string | undefined;
};
const KEY = Symbol("office");
export const provideOffice = (office: OfficeContext) => setContext(KEY, office);
export const useOffice = () => getContext<OfficeContext>(KEY);
