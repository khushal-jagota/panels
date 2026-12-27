/** Which final page shows, for as long as the window lasts. */
export const finalPageShown = $state<{
  /** The User asked for the standard page. */
  standard: boolean;
  /** The page of The Boss that cannot show, and why. One that does not fit can show in another window. */
  failed: { file: string; why: string; fits: boolean } | null;
}>({ standard: false, failed: null });
