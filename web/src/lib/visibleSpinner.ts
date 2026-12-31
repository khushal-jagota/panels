import { alignSpin, pauseSpin } from "./spinnerClock";

let observer: IntersectionObserver | undefined;

export function visibleSpinner(node: HTMLElement, turning: boolean) {
  function stop() {
    observer?.unobserve(node);
    alignSpin(node);
  }
  function update(active: boolean) {
    if (!active) return stop();
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) alignSpin(entry.target);
        else pauseSpin(entry.target);
      }
    });
    observer.observe(node);
  }
  // `stop` reads animations, which forces a style pass for each row of a long list.
  if (turning) update(true);
  return { update, destroy: () => observer?.unobserve(node) };
}
