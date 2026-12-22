import { getContext, setContext } from "svelte";

export type OfficeContext = {
  /** The first step stands there when the office opens. Only later steps move in. */
  opened: boolean;
  back: (() => void) | undefined;
};
const KEY = Symbol("office");
export const provideOffice = (office: OfficeContext) => setContext(KEY, office);
export const useOffice = () => getContext<OfficeContext>(KEY);
