/** How long the office stays dark before The Boss says hello. */
const DARK_MS = 900;

/** The light of the office at Hello: down at first, and up once. Call it while a component starts. */
export function helloLight(saysHello: () => boolean): { readonly up: boolean } {
  let waited = $state(matchMedia("(prefers-reduced-motion: reduce)").matches);
  $effect(() => {
    const timer = setTimeout(() => { waited = true; }, DARK_MS);
    return () => clearTimeout(timer);
  });
  return { get up() { return waited || !saysHello(); } };
}
