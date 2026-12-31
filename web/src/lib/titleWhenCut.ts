/** A name that does not fit on its line gets the one tooltip, on hover and on keyboard focus. */
export function titleWhenCut(control: HTMLElement, name: string) {
  let whole = name;
  const words = control.querySelector<HTMLElement>(".settled-name, .page-name")!;
  control.dataset.cutName = "";
  const check = () => {
    if (words.scrollWidth > words.clientWidth) control.title = whole;
    else control.removeAttribute("title");
  };
  const sizes = new ResizeObserver(check);
  sizes.observe(words);
  return {
    update(next: string) { whole = next; check(); },
    destroy() { sizes.disconnect(); },
  };
}
